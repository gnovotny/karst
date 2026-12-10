import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { afterAll, afterEach, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";

/**
 * After `skip` reads, the next `remaining` owner artifact authority reads name another artifact on
 * `side` (restart restore tests): restored owners then differ from the accepted record's ids.
 */
const artifactAuthorityFault = vi.hoisted(() => ({
  skip: 0,
  remaining: 0,
  side: "client" as "client" | "server",
}));
vi.mock("../../authoring/src/project-revision-codecs.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../authoring/src/project-revision-codecs.js")>();
  return {
    ...actual,
    acceptedArtifactAuthorityIdsV1: (
      owners: Parameters<typeof actual.acceptedArtifactAuthorityIdsV1>[0],
    ) => {
      const ids = actual.acceptedArtifactAuthorityIdsV1(owners);
      if (artifactAuthorityFault.remaining === 0) return ids;
      if (artifactAuthorityFault.skip > 0) {
        artifactAuthorityFault.skip -= 1;
        return ids;
      }
      artifactAuthorityFault.remaining -= 1;
      return Object.freeze({
        ...ids,
        [`${artifactAuthorityFault.side}ArtifactAuthorityId`]: `b3:${"0".repeat(32)}`,
      });
    },
  };
});
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import ts from "@typescript/typescript6";
import { hashCanonicalId } from "@karst/crypto";
import * as hashing from "@karst/crypto";
import * as effects from "../../nf-effects/src/index.js";
import * as nfTransform from "../../nf-transform/src/index.js";
import {
  canonicalBytewiseCompare,
  emitProjectDialectDts,
  seedUnitEnvironmentReadNamesV1,
  sourceContentHash,
} from "@karst/nf-transform";
import { asReleaseImageId } from "@karst/atlas";
import {
  ecosystemCandidateIdentityOf,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import {
  clientTransformPort,
  decodeClientTransformReply,
  encodeClientTransformRequest,
  handleClientTransformRequest,
  installClientTransformPort,
  type ClientTransformPort,
  type ClientTransformReply,
} from "../../client-compiler/src/compile/client-transform-port";
import {
  clientCompileJobKeyV1,
  clientCompileJobLinkKeyV1,
} from "../../client-compiler/src/compile/compile-job-restore";
import { resetChunkScanCachesForTests } from "../../client-compiler/src/compile/import-merge";
import { resetUiProjectionChecksForTests } from "../../client-compiler/src/compile/ui-server-revision";
import {
  createNativeWorkspaceBindingV2,
  createPortableSavedWorkspaceSnapshotterV2,
  MemoryProjectContentAcknowledgementStore,
  MemoryProjectContentBlobStore,
} from "@karst/authoring/project-workspace";
import {
  abandonProjectAuthoringAttemptV1,
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  createProjectAdmissionPolicyV1,
  openFileAcceptedProjectHistory,
  type FinalAuthoringPolicyAuthorityV1,
  type NativeAcceptedProjectHistory,
  type ProjectInstalledCheckerBackendFactoryV1,
  type ProjectInstalledCheckerBackendSelectorV1,
  projectInstalledCheckerAuthorityComponentV1,
  type ProjectAuthoringSessionFifo,
  SolidCatalogSurface,
} from "@karst/authoring/project-session";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerStartupWorkV1,
  type InstalledCheckerVerdictBackendV1,
  type VerdictDiagnostic,
} from "@karst/ts-checker";
import {
  acceptedServerArtifactPiecesOf,
  acceptedServerArtifactPieceSource,
  decodeAcceptedServerArtifact,
  issuedServerRecordOf,
} from "@karst/app-host/publication";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "@karst/style-engine/cold-style-runtime";
import { productionStyleEngineAuthority } from "@karst/style-engine/project-authority";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures.js";
import { claimEcosystemBuilder } from "../../authoring/test/project-preparation-fixture.js";
import { FILE_ROUTE_SOURCES } from "./file-route-project-fixture.js";

import {
  createProjectAuthoringHostV2,
  ownIssuedInterpretedDeliveryArtifactV2,
  createProjectAuthoringMutationGateV1,
  type FinalProjectPublicationBuilderV2,
} from "../src/project-authoring-host.js";
import { readProjectDraftNormV1 } from "../src/project-source-target.js";
import type { ProjectActivityEmit } from "../src/activity.js";
import { createBoundedLocalDogfoodContentInstaller } from "../src/bounded-local-dogfood-installer.js";
import { createFinalNativeWorkspaceDeliveryV1 } from "../src/final-native-workspace-delivery.js";
import { createFinalProjectPublicationBuilderV2 } from "../src/project-delivery-materializer.js";
import {
  createProjectSessionAuthorities,
  projectBaseDerivationContextV1,
} from "../src/session-authorities.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import { createInstalledCheckerSelectionOwnerV1 } from "../src/installed-checker-selection.js";
import { ecosystemGraphIdentity } from "../src/project-dependencies.js";
import { createFsEcosystemMaterialStore } from "../src/ecosystem-material.js";
import { resetClosureAnalysisMemoV1, uniformHostExecutorsV1 } from "@karst/nf-core";
import { admitProjectStartupConfigurationV1 } from "../src/startup-admission.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";
import type { CompileRevisionPorts } from "../../authoring/src/client-revision-core.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import {
  canonicalProjectContentAcknowledgement,
  canonicalSavedWorkspaceRevisionV2,
  projectAssetContentIdV1,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
} from "../../authoring/src/project-preparation-foundation.js";
import { decodeAcceptedHistoryStyleObject } from "../../authoring/src/accepted-project-history/objects.js";
import { encodeProjectAnalysisSnapshotV2 } from "../../authoring/src/project-analysis-snapshot-v2.js";
import type { ResolvedDerivationContextV1 } from "../../authoring/src/project-revision-values.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { projectPublishedFileBytes, projectServerPieceBytes } from "../src/publication-reader.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_INSTALLED_RUNTIME_AUTHORITY,
  TEST_KARST_SOLID_PEER_EDGES,
  testCheckerInputs,
} from "./project-dependencies-fixture.js";
import { publicAssessmentDiagnosticRowV1 } from "../src/patch-apply-projection.js";
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";
import { readStarter } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import { CATALOG_THEME_ADMITTED_MANIFEST } from "../../style-engine/test/catalog-theme-fixture.js";

const STARTER_APP_CSS = readStarter("empty", CHECKOUT_STARTERS).files.find(
  (file) => file.path === "src/app.css",
)!.content;
const MATERIALIZATION = vi.hoisted(() => ({ fail: false }));
const POLICY = vi.hoisted(() => ({ refuse: false }));
const PREPROCESSED_SOURCES = vi.hoisted(() => [] as string[]);
const RECOVERY_PARSING = vi.hoisted(() => ({
  active: false,
  facts: [] as string[],
  oracle: [] as string[],
}));
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { readonly default: typeof actual }).default, {
    get(target, property, receiver) {
      if (property === "preProcessFile")
        return (...args: Parameters<typeof target.preProcessFile>) => {
          PREPROCESSED_SOURCES.push(args[0]);
          return target.preProcessFile(...args);
        };
      if (property !== "createSourceFile") return Reflect.get(target, property, receiver);
      return (...args: Parameters<typeof target.createSourceFile>) => {
        if (RECOVERY_PARSING.active) {
          const stack = new Error().stack ?? "";
          const oracleWitness =
            stack.includes("authoredTypeReferenceDirectives") ||
            stack.includes("renderWitnessDocumentV1");
          (oracleWitness ? RECOVERY_PARSING.oracle : RECOVERY_PARSING.facts).push(args[0]);
        }
        return target.createSourceFile(...args);
      };
    },
  });
  return { ...actual, default: compiler };
});
vi.mock("@karst/authoring/project-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/authoring/project-session")>();
  return {
    ...actual,
    async materializeClientRevisionClaimOwnerV1(
      ...args: Parameters<typeof actual.materializeClientRevisionClaimOwnerV1>
    ) {
      if (MATERIALIZATION.fail) throw new Error("injected async client materialization failure");
      return actual.materializeClientRevisionClaimOwnerV1(...args);
    },
    async materializeClientRevisionPublicationOwnerV1(
      ...args: Parameters<typeof actual.materializeClientRevisionPublicationOwnerV1>
    ) {
      if (MATERIALIZATION.fail) throw new Error("injected async client materialization failure");
      return actual.materializeClientRevisionPublicationOwnerV1(...args);
    },
  };
});

const E = new TextEncoder();
const TEST_SERVING_PROJECTION = Object.freeze({ topicNames: Object.freeze([]) });
const GATE_D_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
const roots: string[] = [];
const checkerBackends = new Set<InstalledCheckerVerdictBackendV1>();
let checkerRoot = "";
let checkerFactory: ProjectInstalledCheckerBackendFactoryV1;
/** The same installation's checker with file-routed pages on. */
let fileRoutesCheckerFactory: ProjectInstalledCheckerBackendFactoryV1;
const historyRoots = new WeakMap<NativeAcceptedProjectHistory, string>();
/** Hosts created since the last test ended; each flushes its pending analysis snapshot then. */
const hosts = new Set<{ flushAnalysisSnapshot(): Promise<unknown> }>();
async function installedCheckerFactory(
  root: string,
  fileRoutes?: boolean,
  ...install: Parameters<typeof installTestDependencies> extends [string, ...infer Rest]
    ? Rest
    : never
): Promise<ProjectInstalledCheckerBackendFactoryV1> {
  const acquired = installedTypeCheckerAuthority(
    ...testCheckerInputs(await installTestDependencies(root, ...install), fileRoutes),
    installedCheckerProjectDialectV1(emitProjectDialectDts(TEST_SERVING_PROJECTION)),
    "tsrs",
  );
  return Object.freeze({
    authorityId: acquired.authorityId,
    servingProjection: TEST_SERVING_PROJECTION,
    acquisitionWork: acquired.work,
    async create() {
      const attempt = await createInstalledCheckerVerdictBackendV1(acquired.authority);
      if (attempt.kind === "ready") checkerBackends.add(attempt.backend);
      return attempt;
    },
  });
}

beforeAll(async () => {
  checkerRoot = mkdtempSync(join(tmpdir(), "karst-project-authoring-checker-"));
  await installTestReleasePackages(checkerRoot);
  checkerFactory = await installedCheckerFactory(checkerRoot);
  fileRoutesCheckerFactory = await installedCheckerFactory(checkerRoot, true);
}, 60_000);

afterEach(async () => {
  MATERIALIZATION.fail = false;
  POLICY.refuse = false;
  // A commit arms the host's analysis snapshot flush (one second of quiet). Flush it now, or it
  // runs during a later test and its analyses land in that test's work counters and spies.
  await Promise.all([...hosts].map((current) => current.flushAnalysisSnapshot()));
  hosts.clear();
  await Promise.all([...checkerBackends].map((backend) => backend.close()));
  checkerBackends.clear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
  if (checkerRoot.length > 0) rmSync(checkerRoot, { recursive: true, force: true });
});

function context(): ResolvedDerivationContextV1 {
  return contextFor(checkerFactory);
}

function contextFor(
  installedChecker: ProjectInstalledCheckerBackendFactoryV1,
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
          name: `${kind}-project-authoring-host`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
        }),
      ],
    });
  const checkerComponent = projectInstalledCheckerAuthorityComponentV1(
    installedChecker.authorityId,
  );
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: Object.freeze([
        Object.freeze({
          revision: 1 as const,
          name: "parser-compiler-project-authoring-host",
          version: "v1",
          bytes: E.encode("parser-compiler:1"),
        }),
        checkerComponent,
      ]),
    }),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

function projectSource(value: number) {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          'import { createSignal } from "solid-js";\n' +
            "export default function App(){ const [n, setN] = createSignal(1); " +
            "return <main onClick={() => setN(n() + 1)}>{n()}</main>; }\n",
        ),
      }),
      Object.freeze({
        path: "app/value.tsx",
        kind: "module" as const,
        bytes: E.encode(
          `export function helper(){ return ${value}; }\n` +
            `export function Value(){ return <span>${value}</span>; }\n`,
        ),
      }),
    ]),
  });
}

function typeDependencyProjectSource(type: string) {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode("export default function App(){ return <main>ok</main>; }\n"),
      }),
      Object.freeze({
        path: "app/value.ts",
        kind: "module" as const,
        bytes: E.encode('export const value: import("./types").Value = "ok";\n'),
      }),
      Object.freeze({
        path: "app/types.ts",
        kind: "module" as const,
        bytes: E.encode(`export type Value = ${type};\n`),
      }),
    ]),
  });
}

function handlerPropsProjectSource(
  expression: "props.handler" | "props.hanlder" | "props.label",
  handlerType = "() => void",
  typeCheckExpression = false,
) {
  const body = typeCheckExpression
    ? [
        `  const handler: () => void = ${expression};`,
        "  return <button onClick={handler}>Save</button>;",
      ]
    : [`  return <button onClick={${expression}}>Save</button>;`];
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          [
            `export function App(props: { handler: ${handlerType}; label: string }) {`,
            ...body,
            "}",
            "",
          ].join("\n"),
        ),
      }),
    ]),
  });
}

function libReferenceProjectSource(includeDirective: boolean) {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode("export default function App(){ return <main>ok</main>; }\n"),
      }),
      Object.freeze({
        path: "app/lib.ts",
        kind: "module" as const,
        bytes: E.encode(
          `${includeDirective ? '/// <reference lib="esnext.disposable" />\n' : ""}` +
            "export const marker = 1;\n",
        ),
      }),
      Object.freeze({
        path: "app/use.ts",
        kind: "module" as const,
        bytes: E.encode("export function consume(resource: Disposable){ return resource; }\n"),
      }),
    ]),
  });
}

function ecosystemProjectSource(installed: boolean) {
  const project = projectSource(1);
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze(
      project.files.map((file) =>
        file.path !== "app/value.tsx"
          ? file
          : Object.freeze({
              ...file,
              bytes: E.encode(
                (installed ? 'import { Button } from "@kobalte/core/button";\n' : "") +
                  `export function Value(){ ${installed ? "Button; " : ""}return <span>1</span>; }\n`,
              ),
            }),
      ),
    ),
  });
}

function styledEcosystemProjectSource(installed: boolean, value: number) {
  const project = styledProjectSource("p-4", value);
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze(
      project.files.map((file) =>
        file.path === "app/value.tsx"
          ? Object.freeze({
              ...file,
              bytes: E.encode(
                (installed ? 'import { Button } from "@kobalte/core/button";\n' : "") +
                  `export function Value(){ ${installed ? "Button; " : ""}return <span>${value}</span>; }\n`,
              ),
            })
          : file.path === "app/styles.css"
            ? Object.freeze({ ...file, bytes: E.encode(`.p-4 { padding: ${value}rem; }\n`) })
            : file,
      ),
    ),
  });
}

function styledProjectSource(classes: string, value: number) {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          'import { createSignal } from "solid-js";\n' +
            'import "./styles.css";\n' +
            `export default function App(){ const [n, setN] = createSignal(1); ` +
            `return <main class="${classes}" onClick={() => setN(n() + 1)}>{n()}</main>; }\n`,
        ),
      }),
      Object.freeze({
        path: "app/styles.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".p-4 { padding: 1rem; }\n.grid { display: grid; }\n"),
      }),
      Object.freeze({
        path: "app/value.tsx",
        kind: "module" as const,
        bytes: E.encode(`export function Value(){ return <span>${value}</span>; }\n`),
      }),
    ]),
  });
}

function publicationProjectSource(value = 1) {
  const project = styledProjectSource("p-4 logo", value);
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      ...project.files.map((file) =>
        file.path === "app/styles.css"
          ? Object.freeze({
              ...file,
              bytes: E.encode(
                '@import "./nested.css";\n' +
                  '.p-4 { padding: 1rem; }\n.logo { background-image: url("./style-logo.png"); }\n',
              ),
            })
          : file.path === "app/value.tsx"
            ? Object.freeze({
                ...file,
                bytes: E.encode(
                  'import { Button } from "@kobalte/core/button";\n' +
                    `export function Value(){ Button; return <span>${value}</span>; }\n`,
                ),
              })
            : file,
      ),
      Object.freeze({
        path: "app/nested.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".nested { display: block; }\n"),
      }),
    ]),
  });
}

function t9pProjectSource(
  privateValue: number,
  target: "left" | "right",
  rightKind: "absent" | "plain" | "router" | "router-bad-field",
) {
  const selectedSuffix = target === "left" ? "Left" : "Right";
  const targetSource = (name: "left" | "right") => {
    const suffix = name === "left" ? "Left" : "Right";
    return rightKind === "router" && name === "right"
      ? [
          'import { action, query } from "@solidjs/router";',
          'import { create, find } from "karst/db";',
          `export async function read${suffix}Server(value: number): Promise<number> { "use server"; await find({ collection: "task", select: { title: true } }); return value; }`,
          `export async function mutate${suffix}Server(): Promise<number> { "use server"; await create({ collection: "task", data: { title: "next" } }); return 1; }`,
          `export const read${suffix} = query(read${suffix}Server, "read");`,
          `export const mutate${suffix} = action(mutate${suffix}Server);`,
          "",
        ].join("\n")
      : rightKind === "router-bad-field" && name === "right"
        ? [
            'import { action, query } from "@solidjs/router";',
            'import { create, find } from "karst/db";',
            `export async function read${suffix}Server(value: number): Promise<number> { "use server"; await find({ collection: "task", select: { title: true } }); return value; }`,
            `export async function mutate${suffix}Server(): Promise<number> { "use server"; await create({ collection: "task", data: { title: 42 } }); return 1; }`,
            `export const read${suffix} = query(read${suffix}Server, "read");`,
            `export const mutate${suffix} = action(mutate${suffix}Server);`,
            "",
          ].join("\n")
        : [
            `export async function read${suffix}(value: number): Promise<number> { return value; }`,
            `export async function mutate${suffix}(): Promise<number> { return 1; }`,
            "",
          ].join("\n");
  };
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/left.ts",
        kind: "module" as const,
        bytes: E.encode(targetSource("left")),
      }),
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          [
            `import { read${selectedSuffix} as read, mutate${selectedSuffix} as mutate } from "./${target}";`,
            `function privateHelper(): number { return ${privateValue}; }`,
            "export function current(): unknown { return [(mutate)(), privateHelper()]; }",
            "export default function App() { const value = (read)(1); return <main>{value}:{privateHelper()}</main>; }",
            "",
          ].join("\n"),
        ),
      }),
      Object.freeze({
        path: "app/schema.ts",
        kind: "module" as const,
        bytes: E.encode(
          [
            'import { collection } from "karst/db";',
            'export const Task = collection("task", { title: { type: "text" } });',
            "",
          ].join("\n"),
        ),
      }),
      Object.freeze({
        path: "app/deal.ts",
        kind: "module" as const,
        bytes: E.encode(
          [
            'import { collection } from "karst/db";',
            'export const Deal = collection("deal", { company: { type: "relationship", collection: "company" } });',
            'export function companyName(company: { readonly name: string | null }): string { return company.name ?? ""; }',
            "",
          ].join("\n"),
        ),
      }),
      Object.freeze({
        path: "app/company.ts",
        kind: "module" as const,
        bytes: E.encode(
          'import { collection } from "karst/db";\n' +
            'export const Company = collection("company", { name: { type: "text" } });\n',
        ),
      }),
      ...(rightKind === "absent"
        ? []
        : [
            Object.freeze({
              path: "app/right.ts",
              kind: "module" as const,
              bytes: E.encode(targetSource("right")),
            }),
          ]),
    ]),
  });
}

async function sourceChangeBetween(
  basis: NonNullable<ReturnType<Awaited<ReturnType<typeof host>>["acceptedSnapshot"]>>,
  before: ReturnType<typeof t9pProjectSource>,
  after: ReturnType<typeof t9pProjectSource>,
  derivationContext: ResolvedDerivationContextV1,
) {
  const prior = new Map(before.files.map((file) => [file.path, file]));
  const changes: (
    | Readonly<{
        operation: "create-source-unit";
        path: string;
        source: Uint8Array;
      }>
    | Readonly<{
        operation: "replace-source-unit";
        path: string;
        expectedContentHash: `b3:${string}`;
        source: Uint8Array;
      }>
  )[] = [];
  for (const file of after.files) {
    const existing = prior.get(file.path);
    if (existing === undefined) {
      changes.push(
        Object.freeze({
          operation: "create-source-unit",
          path: file.path,
          source: Uint8Array.from(file.bytes),
        }),
      );
    } else if (!Buffer.from(existing.bytes).equals(Buffer.from(file.bytes))) {
      changes.push(
        Object.freeze({
          operation: "replace-source-unit",
          path: file.path,
          expectedContentHash: await sourceContentHash(existing.bytes),
          source: Uint8Array.from(file.bytes),
        }),
      );
    }
  }
  if (changes.length === 0) throw new Error("T9P source transition is empty");
  return Object.freeze({
    kind: "project-source" as const,
    change: Object.freeze({
      kind: "source-change" as const,
      version: 1 as const,
      basis,
      changes: Object.freeze(changes) as readonly [
        (typeof changes)[number],
        ...(typeof changes)[number][],
      ],
    }),
    derivationContext,
  });
}

async function savedWorkspaceRevision(
  source: ReturnType<typeof styledProjectSource>,
  generation: number,
  assetBytes?: Uint8Array,
  publicAssets: readonly { readonly path: string; readonly bytes: Uint8Array }[] = [],
) {
  const sources = await Promise.all(
    source.files.map(async (file) => {
      const text = new TextDecoder().decode(file.bytes);
      return Object.freeze({
        canonicalPath: file.path,
        contentHash: await sourceContentHash(file.bytes),
        bytes: Uint8Array.from(file.bytes),
        scriptSnapshot: ts.ScriptSnapshot.fromString(text),
      });
    }),
  );
  const assets = Object.freeze([
    ...(assetBytes === undefined ? [] : [savedProjectAssetV1("public/logo.png", assetBytes)]),
    ...publicAssets.map((asset) => savedProjectAssetV1(asset.path, asset.bytes)),
  ]);
  const ref = Object.freeze({
    attachmentId: "project-authoring-host-native",
    bindingIncarnation: 1,
    generation,
    contentId: savedWorkspaceContentIdV2(
      sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
      assets.map(({ path, contentId, byteLength, mimeType }) => ({
        path,
        contentId,
        byteLength,
        mimeType,
      })),
    ),
  });
  return canonicalSavedWorkspaceRevisionV2({
    revision: 2,
    ref,
    watchCursors: Object.freeze([]),
    sources: Object.freeze(sources),
    assets,
  });
}

function acceptedStyleIds(
  publication: NonNullable<
    Extract<
      Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>,
      { kind: "loaded" }
    >["material"]["stylePublication"]
  >,
) {
  const decoded = publication.objects.map((object) =>
    decodeAcceptedHistoryStyleObject(object.bytes),
  );
  const state = decoded.find((object) => object.kind === "accepted-state");
  const accumulator = decoded.find((object) => object.kind === "accumulator");
  const artifact = decoded.find((object) => object.kind === "artifact");
  if (
    state?.kind !== "accepted-state" ||
    accumulator?.kind !== "accumulator" ||
    artifact?.kind !== "artifact"
  ) {
    throw new Error("accepted style publication is incomplete");
  }
  const id = (value: unknown, field: string): string => {
    if (value === null || typeof value !== "object") {
      throw new Error(`accepted style ${field} value is malformed`);
    }
    const selected = Reflect.get(value, field);
    if (typeof selected !== "string") {
      throw new Error(`accepted style ${field} is malformed`);
    }
    return selected;
  };
  return Object.freeze({
    acceptedStyleStateId: id(state.value, "acceptedStyleStateId"),
    accumulatorId: id(accumulator.value, "accumulatorId"),
    artifactId: id(artifact.value, "artifactId"),
  });
}

function artifact(label: string) {
  const bytes = E.encode(label);
  return Object.freeze({ id: hashCanonicalId("b3:", bytes), bytes });
}

function session(): ProjectAuthoringSessionFifo {
  return createProjectAuthoringSessionFifo();
}

async function persistedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const directory = mkdtempSync(join(tmpdir(), "karst-project-authoring-ecosystem-"));
  roots.push(directory);
  const store = createFsEcosystemMaterialStore(directory);
  const base = await clientEcosystemBuilderFixture();
  const installedGraphIdentity = `b3:${"1".repeat(32)}` as const;
  const candidates = new Map<string, EcosystemCandidateIdentityV1>();
  const key = (options: Parameters<EcosystemBundleBuilder>[0], moduleHash: string) =>
    JSON.stringify([options.libraryHash, moduleHash, [...options.specifiers].sort()]);
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      const material = await store.putCandidate({
        installedGraphIdentity,
        sortedRequestedSpecifiers,
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        module,
      });
      candidates.set(key(options, module.hash), ecosystemCandidateIdentityOf(material));
      return module;
    },
    {
      library: base.library,
      installedGraphIdentity,
      candidateFor: (
        options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(key(options, module.hash)),
    },
  );
}

/** Admitted package CSS of the hosts this file creates; a test that needs the catalog theme swaps it. */
let hostStyleAdmitted = EMPTY_COLD_STYLE_ADMITTED_MANIFEST;
async function host(
  history: NativeAcceptedProjectHistory,
  clientEcosystemBuilder?: EcosystemBundleBuilder,
  clientPorts?: CompileRevisionPorts,
  checkerBackendFactory:
    | ProjectInstalledCheckerBackendFactoryV1
    | ProjectInstalledCheckerBackendSelectorV1 = checkerFactory,
  publication?: FinalProjectPublicationBuilderV2,
  policy?: FinalAuthoringPolicyAuthorityV1,
  solidCatalog: SolidCatalogSurface = SolidCatalogSurface.open(),
  authoringSession: ProjectAuthoringSessionFifo = session(),
  autoRepair = false,
  contextMode?: "explicit-browser",
) {
  const ecosystemBuilder = clientEcosystemBuilder ?? (await persistedEcosystemBuilder());
  const created = createProjectAuthoringHostV2({
    session: authoringSession,
    autoRepair,
    history,
    authorities: Object.freeze({
      tenantId: "project-authoring-host",
      clientEcosystemBuilder: ecosystemBuilder,
      solidCatalog,
      createCheckerBackend: checkerBackendFactory,
    }),
    producers: Object.freeze({
      projectId: "project-authoring-host",
      activationId: hashCanonicalId("b3:", E.encode("project-authoring-host-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      ...(contextMode === undefined ? {} : { contextMode }),
      preferredModule: "app/main.tsx",
      clientPorts:
        clientPorts ??
        Object.freeze({
          publish: async (modules: readonly { readonly hash: string }[]) =>
            Object.freeze({
              imageId: asReleaseImageId(
                hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
              ),
            }),
        }),
    }),
    style: Object.freeze({
      candidateDiscovery: "nf" as const,
      provenance: Object.freeze({
        origin: "session" as const,
        generationTier: "workspace-author" as const,
      }),
      native: styleCompileNativeAuthority(),
      admitted: hostStyleAdmitted,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    }),
    policy:
      policy ??
      Object.freeze({
        revision: 1 as const,
        gateRuleEpoch: "project-authoring-host-policy/1",
        policyContextId: hashCanonicalId("b3:", E.encode("project-authoring-host-policy")),
        evaluate: () =>
          POLICY.refuse
            ? Object.freeze({
                outcome: "refuse" as const,
                diagnostics: Object.freeze([
                  Object.freeze({
                    code: "KST_AUTHORING_COORDINATION_FAILED",
                    fault: "system" as const,
                    repairId: "report-system-fault",
                    params: Object.freeze([]),
                  }),
                ] as const),
              })
            : Object.freeze({ outcome: "allow" as const }),
      }),
    delivery: Object.freeze({
      workspacePrecondition: () => Object.freeze({ kind: "absent" as const }),
      publication:
        publication ??
        Object.freeze({
          async build(input: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]) {
            if (
              input.correspondence?.correspondenceId !== input.sourceTarget.correspondenceId ||
              (input.correspondence !== undefined &&
                (input.correspondence.nextRosterId !== input.sourceTarget.rosterId ||
                  JSON.stringify(input.correspondence.toHead) !==
                    JSON.stringify(input.sourceTarget.head)))
            ) {
              throw new TypeError(
                "publication builder did not receive the accepted successor correspondence",
              );
            }
            const browserShellRuntime = artifact("project-authoring-host-browser-shell");
            // Restart reads only the served client module from the contract envelope.
            const servingContract = artifact(
              JSON.stringify({
                kind: "project-serving-contract-v7",
                value: {
                  publication: {
                    receipt: {
                      coldModule:
                        input.client === undefined
                          ? null
                          : { url: input.client.url, hash: input.client.hash },
                    },
                  },
                },
              }),
            );
            const serverPieces = acceptedServerArtifactPiecesOf(input.serverArtifact.bytes);
            const serverRecord =
              input.serverRecordId === undefined
                ? undefined
                : issuedServerRecordOf(input.serverRecordId);
            input.observeWork(
              Object.freeze({
                phase: "artifact-collection" as const,
                attemptsStarted: 1,
                attemptsCompleted: 1,
                artifactCount: 2,
                artifactBytes:
                  browserShellRuntime.bytes.byteLength + servingContract.bytes.byteLength,
                partitionNodesVisited: 0,
                partitionOwnersVisited: 0,
                inputModuleBytes: 0,
              }),
            );
            return Object.freeze({
              intent: Object.freeze({
                revision: 4 as const,
                head: input.occurrence.head,
                sourceManifestId: input.occurrence.sourceManifestId,
                projectAssetManifestId: input.occurrence.projectAssetManifestId,
                normalizedProjectRevisionId: input.occurrence.normalizedProjectRevisionId,
                sourceTarget: input.sourceTarget,
                content: Object.freeze({
                  kind: "install-required" as const,
                  expectedWorkspaceRevision: input.expectedWorkspaceRevision,
                }),
                clientArtifactId: input.clientPublication.compilerExecutionId,
                serverArtifactId: input.serverArtifact.id,
                serverPieceIds: Object.freeze(serverPieces.map((piece) => piece.id).sort()),
                ...(serverRecord === undefined
                  ? {}
                  : {
                      interpreted: Object.freeze({
                        clientRecordId: null,
                        serverRecordId: serverRecord.id as `b3:${string}`,
                        unitIds: Object.freeze(
                          [...serverRecord.units.keys()].sort() as `b3:${string}`[],
                        ),
                        partIds: Object.freeze([...serverRecord.recordParts.keys()].sort()),
                      }),
                    }),
                ...(input.prepared.ecosystem === undefined
                  ? {}
                  : { ecosystem: input.prepared.ecosystem }),
                ...(input.style === null
                  ? {}
                  : {
                      style: Object.freeze({
                        acceptedStyleStateId: input.style.binding.acceptedStyleStateId,
                        styleArtifactId: input.style.binding.artifactId,
                      }),
                    }),
                browserShellRuntimeId: browserShellRuntime.id,
                servingContractId: servingContract.id,
              }),
              artifacts: Object.freeze([
                input.serverArtifact,
                ...serverPieces,
                ...input.ecosystemArtifacts,
                browserShellRuntime,
                servingContract,
                ...(serverRecord === undefined
                  ? []
                  : [
                      { id: serverRecord.id, bytes: serverRecord.recordBytes },
                      ...[...serverRecord.recordParts].map(([id, bytes]) => ({ id, bytes })),
                      ...[...serverRecord.units].map(([id, bytes]) => ({ id, bytes })),
                    ].map((entry) =>
                      ownIssuedInterpretedDeliveryArtifactV2(entry.id, entry.bytes),
                    )),
              ]),
            });
          },
        }),
    }),
  });
  hosts.add(created);
  return created;
}

function history(mode: "offline" | "serving" = "serving"): NativeAcceptedProjectHistory {
  const root = mkdtempSync(join(tmpdir(), "karst-project-authoring-host-"));
  roots.push(root);
  const created = historyAt(root, mode);
  historyRoots.set(created, root);
  return created;
}

function historyAt(root: string, mode: "offline" | "serving"): NativeAcceptedProjectHistory {
  return createFileAcceptedProjectHistory(root, {
    sessionId: "project-authoring-host",
    walEpoch: "project-authoring-host-epoch",
    mode,
  }).history;
}

async function successorRequest(
  acceptedHistory: NativeAcceptedProjectHistory,
  hostSnapshot: NonNullable<ReturnType<Awaited<ReturnType<typeof host>>["acceptedSnapshot"]>>,
  value: number,
) {
  const accepted = acceptedHistory.accepted();
  if (accepted === null) throw new Error("accepted revision required");
  const loaded = await acceptedHistory.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const prior = loaded.material.source.files.find((file) => file.path === "app/value.tsx");
  const next = projectSource(value).files.find((file) => file.path === "app/value.tsx");
  if (prior === undefined || next === undefined) throw new Error("value source is unavailable");
  return Object.freeze({
    kind: "project-source" as const,
    change: Object.freeze({
      kind: "source-change" as const,
      version: 1 as const,
      basis: hostSnapshot,
      changes: Object.freeze([
        Object.freeze({
          operation: "replace-source-unit" as const,
          path: prior.path,
          expectedContentHash: await sourceContentHash(prior.bytes),
          source: Uint8Array.from(next.bytes),
        }),
      ] as const),
    }),
    derivationContext: context(),
  });
}

describe("project authoring host", () => {
  test("recovers the current styled browser occurrence without async-local history state", async () => {
    const acceptedHistory = history();
    const ecosystem = await persistedEcosystemBuilder();
    const current = await host(
      acceptedHistory,
      ecosystem,
      undefined,
      checkerFactory,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      "explicit-browser",
    );
    const signal = new AbortController().signal;
    const opening = await current.authoring.assess(
      {
        kind: "project-opening",
        source: styledProjectSource("p-4", 1),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const h1 = await current.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (h1.kind !== "accepted" || h1.accepted.styleRoot === undefined) {
      throw new Error("styled browser H1 was not accepted");
    }
    const h1Snapshot = current.acceptedSnapshot();
    if (h1Snapshot === null) throw new Error("browser H1 snapshot is unavailable");
    const before = styledProjectSource("p-4", 1).files[0]!;
    const after = styledProjectSource("p-4 grid", 1).files[0]!;
    const successor = await current.authoring.assess(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: h1Snapshot,
          changes: [
            {
              operation: "replace-source-unit",
              path: before.path,
              expectedContentHash: await sourceContentHash(before.bytes),
              source: after.bytes,
            },
          ],
        },
        derivationContext: context(),
      },
      signal,
    );
    if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
    const h2 = await current.authoring.commit(successor.candidate, undefined, signal, "agent");
    if (h2.kind !== "accepted" || h2.accepted.styleRoot === undefined) {
      throw new Error("styled browser H2 was not accepted");
    }
    expect(h2.accepted.styleRoot.acceptedStyleStateId).not.toBe(
      h1.accepted.styleRoot.acceptedStyleStateId,
    );
    const h1Material = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: h1.accepted.acceptedRevisionId,
      acceptedRecordId: h1.accepted.acceptedRecordId,
    });
    if (h1Material.kind !== "loaded") throw new Error("browser H1 material is unavailable");

    const root = historyRoots.get(acceptedHistory);
    if (root === undefined) throw new Error("browser history root is unavailable");
    const coldHistory = openFileAcceptedProjectHistory(root).history;
    expect((await coldHistory.recover()).kind).toBe("recovered");
    const cold = await host(
      coldHistory,
      ecosystem,
      undefined,
      checkerFactory,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      "explicit-browser",
    );
    const snapshot = cold.acceptedSnapshot();
    if (snapshot === null) throw new Error("browser recovery snapshot is unavailable");
    const originalLoad = coldHistory.loadAcceptedRevision.bind(coldHistory);
    let failOnce = true;
    const load = vi
      .spyOn(coldHistory, "loadAcceptedRevision")
      .mockImplementation(async (selector) => {
        // A different accepted occurrence must never supply H2's style material.
        if (failOnce && selector.acceptedRecordId === h2.accepted.acceptedRecordId) {
          failOnce = false;
          return h1Material;
        }
        return originalLoad(selector);
      });
    const getStore = vi.spyOn(AsyncLocalStorage.prototype, "getStore").mockReturnValue(undefined);
    try {
      const request = {
        snapshot,
        derivationContext: context(),
        reason: "accepted-facts-missing" as const,
      };
      const held = await cold.recovery.recoverAccepted(request, signal);
      expect(held.outcome.kind).toBe("held");
      expect(failOnce).toBe(false);
      load.mockRestore();
      const recovered = await cold.recovery.recoverAccepted(request, signal);
      expect(recovered.outcome.kind).toBe("recovered");
      expect(
        recovered.work.history.some(
          (row) => row.phase === "preparation-material" && row.work.nodesRead > 0,
        ),
      ).toBe(true);
      expect(coldHistory.accepted()?.acceptedRecordId).toBe(h2.accepted.acceptedRecordId);
      expect((await cold.inspection(snapshot)).kind).toBe("available");
    } finally {
      getStore.mockRestore();
      load.mockRestore();
    }
  }, 180_000);

  test("reads which saved paths declare a component from the accepted revision's retained facts", async () => {
    const current = await host(history());
    const signal = new AbortController().signal;
    const files = (value: number) =>
      Object.freeze([
        Object.freeze({
          path: "app/main.tsx",
          kind: "module" as const,
          bytes: E.encode(
            'import "./styles.css";\nimport { count } from "./data";\n' +
              `export default function App(){ return <main class="p-4">{count() + ${value}}</main>; }\n`,
          ),
        }),
        Object.freeze({
          path: "app/data.ts",
          kind: "module" as const,
          bytes: E.encode(`export function count(){ return ${value}; }\n`),
        }),
        Object.freeze({
          path: "app/styles.css",
          kind: "stylesheet" as const,
          bytes: E.encode(`.p-4 { padding: ${value}rem; }\n`),
        }),
      ]);
    const opening = await current.authoring.assess(
      {
        kind: "project-opening",
        source: Object.freeze({ revision: 1 as const, files: files(1) }),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const h1 = await current.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (h1.kind !== "accepted") throw new Error("H1 was not accepted");
    const h1Snapshot = current.acceptedSnapshot()!;
    // The save of every file: a component module, a module with none, a stylesheet.
    const saved = ["app/data.ts", "app/main.tsx", "app/styles.css"];
    const record = h1.accepted.acceptedRecordId;
    expect(current.acceptedComponentPaths!(record, saved)).toEqual(["app/main.tsx"]);
    expect(current.acceptedComponentPaths!(record, ["app/data.ts", "app/styles.css"])).toEqual([]);

    // A saved edit of the component module and the module with none, the paths in its order.
    const change = async (index: number) => ({
      operation: "replace-source-unit" as const,
      path: files(1)[index]!.path,
      expectedContentHash: await sourceContentHash(files(1)[index]!.bytes),
      source: files(2)[index]!.bytes,
    });
    const changes = [await change(0), await change(1)] as const;
    const successor = await current.authoring.assess(
      {
        kind: "project-source",
        change: { kind: "source-change", version: 1, basis: h1Snapshot, changes },
        derivationContext: context(),
      },
      signal,
    );
    if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
    const h2 = await current.authoring.commit(successor.candidate, undefined, signal, "agent");
    if (h2.kind !== "accepted") throw new Error("H2 was not accepted");
    expect(
      current.acceptedComponentPaths!(
        h2.accepted.acceptedRecordId,
        changes.map((row) => row.path),
      ),
    ).toEqual(["app/main.tsx"]);
    // A record that is no longer the accepted one has no facts to read.
    expect(current.acceptedComponentPaths!(record, saved)).toBeUndefined();
  }, 180_000);

  test("reports prebuilt catalog customization KST_PREBUILT_CATALOG_CSS_STALE and missing theme KST_CATALOG_THEME_MISSING on every assessment and after restart, not for the release starter CSS", async () => {
    const signal = new AbortController().signal;
    // Admitted catalog component imports need the catalog's declaration of `Button`, which the
    // stand-in lacks. The built catalog declares each runtime export `any`; this case reads only
    // the declaration and its Solid peer edges, not the bundled runtime `installTestBuiltCatalog`
    // builds with esbuild (4 s), so it adds that one declaration.
    const catalogRoot = mkdtempSync(join(tmpdir(), "karst-project-authoring-catalog-"));
    roots.push(catalogRoot);
    await installTestReleasePackages(catalogRoot);
    const catalogPackage = join(catalogRoot, "node_modules/karst");
    const catalogDeclaration = join(catalogPackage, "dist/catalog/index.d.ts");
    writeFileSync(
      catalogDeclaration,
      `${readFileSync(catalogDeclaration, "utf8")}export declare const Button: any;\n`,
    );
    writeFileSync(
      join(catalogPackage, "package.json"),
      JSON.stringify({
        ...JSON.parse(readFileSync(join(catalogPackage, "package.json"), "utf8")),
        ...TEST_KARST_SOLID_PEER_EDGES,
      }),
    );
    const installedChecker = await installedCheckerFactory(
      catalogRoot,
      false,
      TEST_KARST_SOLID_PEER_EDGES,
    );
    const catalogProject = (css: string, label: string) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          Object.freeze({
            path: "app/main.tsx",
            kind: "module" as const,
            bytes: E.encode(
              'import { Button } from "karst/catalog";\nimport "./styles.css";\n' +
                `export default function App(){ return <main class="p-4"><Button>${label}</Button></main>; }\n`,
            ),
          }),
          Object.freeze({
            path: "app/styles.css",
            kind: "stylesheet" as const,
            bytes: E.encode(css),
          }),
        ]),
      });
    const styleWarnings = (
      assessment: { readonly diagnostics: readonly unknown[] },
      code = "KST_PREBUILT_CATALOG_CSS_STALE",
    ) =>
      assessment.diagnostics
        .map((row) => serveRegisteredDiagnosticV1(publicAssessmentDiagnosticRowV1(row)))
        .filter((row) => row.code === code);
    const open = async (css: string, label = "Go") => {
      const acceptedHistory = history();
      const current = await host(acceptedHistory, undefined, undefined, installedChecker);
      const opening = await current.authoring.assess(
        {
          kind: "project-opening",
          source: catalogProject(css, label),
          assets: { revision: 1, assets: [] },
          derivationContext: contextFor(installedChecker),
        },
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      return { acceptedHistory, current, opening };
    };

    // The starter imports the installed `karst/catalog/theme.css` export.
    hostStyleAdmitted = CATALOG_THEME_ADMITTED_MANIFEST;
    onTestFinished(() => {
      hostStyleAdmitted = EMPTY_COLD_STYLE_ADMITTED_MANIFEST;
    });
    const starter = await open(STARTER_APP_CSS);
    expect(starter.opening.candidate.prepared.style).toBeDefined();
    expect(styleWarnings(starter.opening.candidate.gate.assessment)).toEqual([]);
    expect(
      styleWarnings(starter.opening.candidate.gate.assessment, "KST_CATALOG_THEME_MISSING"),
    ).toEqual([]);
    expect(styleWarnings(starter.opening.candidate.gate.assessment, "KST_OFF_TOKEN_COLOR")).toEqual(
      [],
    );
    // A raw palette class beside the catalog theme's semantic tokens is a non-blocking KST_OFF_TOKEN_COLOR note.
    const raw = await open(
      STARTER_APP_CSS,
      '<span class="bg-rose-600 hover:text-sky-800">Go</span>',
    );
    expect(raw.opening.candidate.gate.assessment.outcome).toBe("allow");
    expect(
      styleWarnings(raw.opening.candidate.gate.assessment, "KST_OFF_TOKEN_COLOR"),
    ).toMatchObject([
      {
        code: "KST_OFF_TOKEN_COLOR",
        fault: "user",
        repair: {
          id: "map-to-token",
          params: {
            path: "app/main.tsx",
            count: "2",
            classes: JSON.stringify(["bg-rose-600", "hover:text-sky-800"]),
            stylesheet: "app/styles.css",
          },
        },
      },
    ]);

    const customCss = '@import "tailwindcss";\n@custom-variant hover (&:focus-visible);\n';
    const { acceptedHistory, current, opening } = await open(customCss);
    const reported = styleWarnings(opening.candidate.gate.assessment);
    expect(reported).toContainEqual({
      code: "KST_PREBUILT_CATALOG_CSS_STALE",
      fault: "user",
      message: "authoring assessment KST_PREBUILT_CATALOG_CSS_STALE",
      repair: {
        id: "set-catalog-css-compiled",
        params: { reasons: JSON.stringify(["custom-variant"]) },
      },
    });
    // This CSS does not import the catalog theme: the gate reports the theme-import repair as well.
    expect(
      styleWarnings(opening.candidate.gate.assessment, "KST_CATALOG_THEME_MISSING"),
    ).toMatchObject([
      {
        code: "KST_CATALOG_THEME_MISSING",
        fault: "user",
        repair: {
          id: "import-catalog-theme",
          params: { stylesheet: "app/styles.css", insert: '@import "karst/catalog/theme.css";' },
        },
      },
    ]);
    const accepted = await current.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("catalog opening snapshot is unavailable");
    // A class-free edit reuses the accepted style artifact; the standing warning is reported again.
    const before = catalogProject(customCss, "Go").files[0]!;
    const edit = async (
      owner: typeof current,
      basis: NonNullable<ReturnType<typeof current.acceptedSnapshot>>,
    ) => {
      const successor = await owner.authoring.assess(
        {
          kind: "project-source",
          change: {
            kind: "source-change",
            version: 1,
            basis,
            changes: [
              {
                operation: "replace-source-unit",
                path: before.path,
                expectedContentHash: await sourceContentHash(before.bytes),
                source: catalogProject(customCss, "Again").files[0]!.bytes,
              },
            ],
          },
          derivationContext: contextFor(installedChecker),
        },
        signal,
      );
      if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
      expect(successor.candidate.prepared.style?.artifactId).toBe(
        opening.candidate.prepared.style?.artifactId,
      );
      return successor;
    };
    const warm = (await edit(current, snapshot)).candidate;
    expect(styleWarnings(warm.gate.assessment)).toEqual(reported);
    await abandonProjectAuthoringAttemptV1(current.authoring, warm);

    // The safety certificate stores the compiler's warnings, so the same change after a restart
    // reuses the stored CSS, builds no compiler and has the same exact assessment diagnostics.
    const root = historyRoots.get(acceptedHistory);
    if (root === undefined) throw new Error("catalog history root is unavailable");
    const coldHistory = openFileAcceptedProjectHistory(root).history;
    expect((await coldHistory.recover()).kind).toBe("recovered");
    const cold = await host(coldHistory, undefined, undefined, installedChecker);
    const coldSnapshot = cold.acceptedSnapshot();
    if (coldSnapshot === null) throw new Error("catalog recovery snapshot is unavailable");
    const recovered = await cold.recovery.recoverAccepted(
      {
        snapshot: coldSnapshot,
        derivationContext: contextFor(installedChecker),
        reason: "accepted-facts-missing",
      },
      signal,
    );
    expect(recovered.outcome.kind).toBe("recovered");
    const restarted = await edit(cold, coldSnapshot);
    expect(restarted.work.preparation[0]).toMatchObject({ tailwindBuilds: 0, lightningPasses: 0 });
    expect(restarted.candidate.gate.assessment.diagnostics).toEqual(
      warm.gate.assessment.diagnostics,
    );
  }, 180_000);

  test("keeps the accepted compiler basis through an in-flight checker cancellation", async () => {
    let abortOnPrepare: AbortController | undefined;
    const cancellingFactory: ProjectInstalledCheckerBackendFactoryV1 = Object.freeze({
      authorityId: checkerFactory.authorityId,
      servingProjection: checkerFactory.servingProjection,
      acquisitionWork: checkerFactory.acquisitionWork,
      async create() {
        const created = await checkerFactory.create();
        if (created.kind !== "ready") return created;
        const backend = created.backend;
        const wrapped: InstalledCheckerVerdictBackendV1 = Object.freeze({
          authorityId: backend.authorityId,
          open: backend.open.bind(backend),
          adopt: backend.adopt.bind(backend),
          async prepare(
            input: Parameters<InstalledCheckerVerdictBackendV1["prepare"]>[0],
            signal?: AbortSignal,
          ) {
            abortOnPrepare?.abort();
            abortOnPrepare = undefined;
            return backend.prepare(input, signal);
          },
          settle: backend.settle.bind(backend),
          close: backend.close.bind(backend),
          get closed() {
            return backend.closed;
          },
        });
        return Object.freeze({ ...created, backend: wrapped });
      },
    });
    const acceptedHistory = history();
    const current = await host(acceptedHistory, undefined, undefined, cancellingFactory);
    const opening = await current.authoring.assess(
      {
        kind: "project-opening",
        source: projectSource(1),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const committed = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted snapshot is unavailable");
    const request = await successorRequest(acceptedHistory, snapshot, 2);

    const controller = new AbortController();
    abortOnPrepare = controller;
    const cancelled = await current.authoring.assess(request, controller.signal);
    if (cancelled.kind !== "cancelled") throw new Error(JSON.stringify(cancelled));
    const cancelledChecker = cancelled.work.preparation[0]?.installedChecker;
    expect(cancelledChecker?.checks).toHaveLength(1);
    // A request in flight never sees the preparation's abort (an aborted request would close the
    // backend): both queries complete, and the checked candidate is abandoned (one settlement).
    expect(cancelledChecker?.checks[0]).toMatchObject({
      lspRequestsStarted: 2,
      lspRequestsCompleted: 2,
      diagnosticQueriesStarted: 2,
      diagnosticQueriesCompleted: 2,
    });
    expect(cancelledChecker?.settlements).toHaveLength(1);
    expect(cancelledChecker?.projection.sourceHashesStarted).toBe(
      cancelledChecker?.projection.sourceHashesCompleted,
    );

    // The accepted compiler basis survives: the retried edit checks again without a recovery.
    const retried = await current.authoring.assess(request, new AbortController().signal);
    if (retried.kind !== "ready") throw new Error(JSON.stringify(retried));
    const retriedChecker = retried.work.preparation[0]?.installedChecker;
    expect(retriedChecker?.startups ?? []).toEqual([]);
    expect(retriedChecker?.checks).toHaveLength(1);
    expect(retriedChecker?.projection.sourceHashesStarted).toBe(
      retriedChecker?.projection.sourceHashesCompleted,
    );
    const advanced = await current.authoring.commit(
      retried.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    expect(advanced.kind).toBe("accepted");
  }, 180_000);

  test("refuses a type-only dependent diagnostic through the affected checker closure", async () => {
    const acceptedHistory = history();
    const current = await host(acceptedHistory);
    const opening = await current.authoring.assess(
      {
        kind: "project-opening",
        source: typeDependencyProjectSource("string"),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const committed = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted snapshot is unavailable");
    const prior = typeDependencyProjectSource("string").files[2]!;
    const request = async (type: string) =>
      Object.freeze({
        kind: "project-source" as const,
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: snapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "replace-source-unit" as const,
              path: prior.path,
              expectedContentHash: await sourceContentHash(prior.bytes),
              source: typeDependencyProjectSource(type).files[2]!.bytes,
            }),
          ] as const),
        }),
        derivationContext: context(),
      });
    const incompatible = await current.authoring.assess(
      await request("number"),
      new AbortController().signal,
    );
    if (incompatible.kind !== "refused") throw new Error(JSON.stringify(incompatible));
    if (!("diagnostics" in incompatible)) throw new Error(JSON.stringify(incompatible));
    expect(incompatible.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          message: expect.stringContaining("string"),
        }),
      ]),
    );
    const refusedChecker = incompatible.work.preparation[0]?.installedChecker;
    // One changed path plus its exact two-path before/current affected closure.
    expect(refusedChecker?.projection.invalidationPathsRead).toBe(3);
    expect(refusedChecker?.projection.sourceHashesStarted).toBe(2);
    expect(refusedChecker?.projection.sourceHashesCompleted).toBe(2);
    expect(refusedChecker?.checks[0]?.diagnosticQueriesCompleted).toBe(2);
    expect(refusedChecker?.settlements).toHaveLength(1);

    const compatible = await current.authoring.assess(
      await request("string | number"),
      new AbortController().signal,
    );
    if (compatible.kind !== "ready") throw new Error(JSON.stringify(compatible));
    expect(
      (
        await current.authoring.commit(
          compatible.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        )
      ).kind,
    ).toBe("accepted");
  }, 180_000);

  test("uses installed checker types for component handlers and intrinsic class repairs", async () => {
    const current = await host(history());
    const assess = (source: ReturnType<typeof handlerPropsProjectSource>) =>
      current.authoring.assess(
        {
          kind: "project-opening" as const,
          source,
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: context(),
        },
        new AbortController().signal,
      );

    const accepted = await assess(handlerPropsProjectSource("props.handler"));
    expect(accepted.kind, JSON.stringify(accepted)).toBe("ready");
    if (accepted.kind !== "ready") throw new Error(JSON.stringify(accepted));
    expect(
      await abandonProjectAuthoringAttemptV1(current.authoring, accepted.candidate),
    ).toMatchObject({ kind: "released" });

    const refusedCases = [
      ["misspelled prop", handlerPropsProjectSource("props.hanlder", "() => void", true), 2551],
      [
        "incompatible callable prop",
        handlerPropsProjectSource("props.handler", "(event: KeyboardEvent) => void", true),
        2322,
      ],
      ["non-callable prop", handlerPropsProjectSource("props.label", "() => void", true), 2322],
    ] as const;
    for (const [name, source, tsCode] of refusedCases) {
      const refused = await assess(source);
      expect(refused.kind, name).toBe("refused");
      if (refused.kind !== "refused" || !("diagnostics" in refused)) {
        throw new Error(name + ": installed checker refusal diagnostics are missing");
      }
      expect(refused.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          fault: "user",
          repair: {
            id: "resolve-type-error",
            params: expect.objectContaining({ tsCode, candidateFile: expect.any(String) }),
          },
        }),
      );
    }

    const module = (text: string) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          Object.freeze({
            path: "app/main.tsx",
            kind: "module" as const,
            bytes: E.encode(text),
          }),
        ]),
      });
    const classes = [
      'function classes() { return "active"; }',
      "export function App() { return <main>",
      "  <div class={classes} />",
      '  <div class={{ active: "yes" }} />',
      "</main>; }",
      "",
    ].join("\n");
    const invalidClasses = await assess(module(classes));
    if (invalidClasses.kind !== "refused" || !("diagnostics" in invalidClasses)) {
      throw new Error(JSON.stringify(invalidClasses));
    }
    for (const [line, column, repair] of [
      [3, 14, { action: "invoke", expression: "classes", replacement: "classes()" }],
      [
        4,
        8,
        { action: "use-boolean-entry", member: "active", expected: "boolean", actual: "string" },
      ],
    ] as const) {
      expect(invalidClasses.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          fault: "user",
          repair: {
            id: "resolve-type-error",
            params: expect.objectContaining({
              attribute: "class",
              ...repair,
              candidateFile: "app/main.tsx",
              candidateLine: line,
              candidateColumn: column,
            }),
          },
        }),
      );
    }

    const missingExport = await assess(
      module(
        [
          'import { MissingCatalogExport } from "karst/catalog";',
          "export function App() { return <MissingCatalogExport />; }",
          "",
        ].join("\n"),
      ),
    );
    if (missingExport.kind !== "refused" || !("diagnostics" in missingExport)) {
      throw new Error(JSON.stringify(missingExport));
    }
    expect(missingExport.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_UNRESOLVED_IMPORT",
        repair: {
          id: "fix-import",
          params: expect.objectContaining({
            name: "MissingCatalogExport",
            candidateFile: "app/main.tsx",
          }),
        },
      }),
    );
  }, 180_000);

  test("locates the checker and compiler refusals in the agent's text after an auto-repair (BUG-005)", async () => {
    const current = await host(
      history(),
      undefined,
      undefined,
      checkerFactory,
      undefined,
      undefined,
      SolidCatalogSurface.open(),
      session(),
      true,
    );
    const module = (text: string) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          Object.freeze({ path: "app/main.tsx", kind: "module" as const, bytes: E.encode(text) }),
        ]),
      });
    // Auto-repair inserts the createSignal import above every later line.
    const typeError = [
      "export default function App() {",
      "  const [count] = createSignal(0);",
      '  const label: number = "no";',
      "  return <main>{count()}{label}</main>;",
      "}",
      "",
    ].join("\n");
    const expectAgentPosition = (
      attempt: Awaited<ReturnType<typeof current.authoring.assess>>,
      text: string,
      site: string,
    ) => {
      if (attempt.kind !== "refused" || !("diagnostics" in attempt))
        throw new Error(JSON.stringify(attempt));
      const start = text.indexOf(site);
      const before = text.slice(0, start).split("\n");
      const [line, column] = [before.length, before.at(-1)!.length + 1];
      expect(attempt.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          message: expect.stringMatching(
            new RegExp(`\\(candidate app/main\\.tsx:${line}:${column}\\)$`, "u"),
          ),
          repair: expect.objectContaining({
            params: expect.objectContaining({
              candidateFile: "app/main.tsx",
              candidateStart: start,
              candidateLine: line,
              candidateColumn: column,
            }),
          }),
        }),
      );
    };

    // Opening derives cold over the repaired bytes.
    const opening = await current.authoring.assess(
      {
        kind: "project-opening",
        source: module(typeError),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expectAgentPosition(opening, typeError, "label:");

    const acceptedText = "export default function App() {\n  return <main>ok</main>;\n}\n";
    const accepted = await current.authoring.assess(
      {
        kind: "project-opening",
        source: module(acceptedText),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (accepted.kind !== "ready") throw new Error(JSON.stringify(accepted));
    expect(
      (
        await current.authoring.commit(
          accepted.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        )
      ).kind,
    ).toBe("accepted");
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted snapshot is unavailable");
    // A change prepares warm over the repaired bytes.
    const change = await current.authoring.assess(
      {
        kind: "project-source",
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: snapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "replace-source-unit" as const,
              path: "app/main.tsx",
              expectedContentHash: await sourceContentHash(E.encode(acceptedText)),
              source: E.encode(typeError),
            }),
          ] as const),
        }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expectAgentPosition(change, typeError, "label:");

    // A compiler producer's own {path,start,end} span is re-addressed too.
    const transfer = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<string> { "use server"; return title; }',
      "export const save = action(persist);",
      "export default function App() {",
      "  const [count] = createSignal(0);",
      "  const run = useAction(save);",
      '  void run.call(null, "draft");',
      "  return <main>{count()}</main>;",
      "}",
      "",
    ].join("\n");
    const refused = await current.authoring.assess(
      {
        kind: "project-source",
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: snapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "replace-source-unit" as const,
              path: "app/main.tsx",
              expectedContentHash: await sourceContentHash(E.encode(acceptedText)),
              source: E.encode(transfer),
            }),
          ] as const),
        }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (refused.kind !== "refused" || !("diagnostics" in refused))
      throw new Error(JSON.stringify(refused));
    const span = (
      refused.diagnostics as readonly {
        readonly code: string;
        readonly message: string;
        readonly repair?: { readonly params: unknown };
      }[]
    ).find((row) => row.code === "KST_ACTION_TRANSFER_UNSUPPORTED");
    if (span === undefined) throw new Error(JSON.stringify(refused.diagnostics));
    const { path, start, end } = span.repair!.params as {
      path: string;
      start: number;
      end: number;
    };
    expect(path).toBe("app/main.tsx");
    expect(transfer.slice(start, end)).toMatch(/^run\b/u);
    const before = transfer.slice(0, start).split("\n");
    expect(span.message).toContain(`app/main.tsx:${before.length}:${before.at(-1)!.length + 1}`);
  }, 180_000);

  test("queries the complete checker roster when an authored lib directive changes", async () => {
    const acceptedHistory = history();
    const current = await host(acceptedHistory);
    const openingSource = libReferenceProjectSource(true);
    const opening = await current.authoring.assess(
      {
        kind: "project-opening",
        source: openingSource,
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const committed = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted snapshot is unavailable");
    const prior = openingSource.files[1]!;
    const changed = libReferenceProjectSource(false).files[1]!;
    const refused = await current.authoring.assess(
      Object.freeze({
        kind: "project-source" as const,
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: snapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "replace-source-unit" as const,
              path: prior.path,
              expectedContentHash: await sourceContentHash(prior.bytes),
              source: changed.bytes,
            }),
          ] as const),
        }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (refused.kind !== "refused") throw new Error(JSON.stringify(refused));
    if (!("diagnostics" in refused)) throw new Error(JSON.stringify(refused));
    expect(refused.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          message: expect.stringContaining("Disposable"),
        }),
      ]),
    );
    const installedChecker = refused.work.preparation[0]?.installedChecker;
    expect(installedChecker?.projection.invalidationPathsRead).toBe(1);
    // Two roster walks over three files: optimistic targets, then opening documents.
    expect(installedChecker?.projection.sourceRosterRowsRead).toBe(6);
    expect(installedChecker?.checks[0]).toMatchObject({
      diagnosticQueriesCompleted: 4,
      componentWitnessQueriesCompleted: 1,
    });
    expect(installedChecker?.projection.sourceHashesCompleted).toBe(
      installedChecker?.projection.sourceHashesStarted,
    );
  }, 180_000);

  test("carries private, retargeted, collection, and Router/query edits through the final production host", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "karst-project-authoring-t9p-"));
    roots.push(projectRoot);
    await installTestReleasePackages(projectRoot);
    const installed = await installTestDependencies(projectRoot);
    const authorities = await createProjectSessionAuthorities(
      projectRoot,
      TEST_INSTALLED_RUNTIME_AUTHORITY,
      TEST_SERVING_PROJECTION,
      undefined,
      undefined,
      installed,
    );
    const selection = createInstalledCheckerSelectionOwnerV1(
      authorities.projectDependencies,
      TEST_SERVING_PROJECTION,
      { checker: "tsrs" },
    );
    try {
      const selected = selection.select(projectBaseDerivationContextV1(authorities, "nf"));
      const acceptedHistory = history();
      const current = await host(
        acceptedHistory,
        authorities.clientEcosystemBuilderFor(),
        undefined,
        selection.backendSelector,
        undefined,
        createProjectAdmissionPolicyV1({ confirmations: true }),
      );
      const derivationContext = selected.context;
      const openingSource = t9pProjectSource(1, "left", "absent");
      const opening = await current.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: openingSource,
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext,
        }),
        new AbortController().signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await current.authoring.commit(
        opening.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));

      const accept = async (
        before: ReturnType<typeof t9pProjectSource>,
        after: ReturnType<typeof t9pProjectSource>,
      ) => {
        const basis = current.acceptedSnapshot();
        if (basis === null) throw new Error("T9P accepted basis is unavailable");
        const assessed = await current.authoring.assess(
          await sourceChangeBetween(basis, before, after, derivationContext),
          new AbortController().signal,
        );
        if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") {
          throw new Error(JSON.stringify(assessed));
        }
        const committed = await current.authoring.commit(
          assessed.candidate,
          assessed.kind === "confirmation-required"
            ? Object.freeze({
                assessmentId: assessed.candidate.gate.assessment.assessmentId,
                confirmationId: `t9p-${assessed.candidate.gate.assessment.assessmentId}`,
              })
            : undefined,
          new AbortController().signal,
          "agent",
        );
        if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
        return assessed.candidate;
      };

      const privateSource = t9pProjectSource(2, "left", "absent");
      const privateEdit = await accept(openingSource, privateSource);
      expect(privateEdit.work.preparation[0]).toMatchObject({
        mode: "warm",
        changedSourceUnits: 1,
        wholeProjectAffected: false,
        incrementalOwners: {
          completeSourceRostersScanned: 0,
          completeNfRostersScanned: 0,
          completeCatalogRostersScanned: 0,
        },
      });
      expect(privateEdit.prepared.semanticFacts.queryUseSiteRoot).toBe(
        opening.candidate.prepared.semanticFacts.queryUseSiteRoot,
      );
      expect(privateEdit.prepared.semanticFacts.routerActionUseSiteRoot).toBe(
        opening.candidate.prepared.semanticFacts.routerActionUseSiteRoot,
      );

      const retargetedSource = t9pProjectSource(2, "right", "plain");
      const retargeted = await accept(privateSource, retargetedSource);
      expect(retargeted.prepared.input).toMatchObject({
        kind: "project-change",
        changeKind: "source-change",
      });
      expect(retargeted.prepared.correspondence.kind).toBe("successor");
      expect(retargeted.work.preparation[0]).toMatchObject({
        mode: "warm",
        changedSourceUnits: 2,
        incrementalOwners: { completeSourceRostersScanned: 0 },
      });
      expect(retargeted.prepared.semanticFacts.queryUseSiteRoot).toBe(
        privateEdit.prepared.semanticFacts.queryUseSiteRoot,
      );
      expect(retargeted.prepared.semanticFacts.routerActionUseSiteRoot).toBe(
        privateEdit.prepared.semanticFacts.routerActionUseSiteRoot,
      );

      const badRouterSource = t9pProjectSource(2, "right", "router-bad-field");
      const badRouterBasis = current.acceptedSnapshot();
      if (badRouterBasis === null) throw new Error("T9P bad-field basis is unavailable");
      const badRouter = await current.authoring.assess(
        await sourceChangeBetween(
          badRouterBasis,
          retargetedSource,
          badRouterSource,
          derivationContext,
        ),
        new AbortController().signal,
      );
      expect(badRouter.kind, JSON.stringify(badRouter)).toBe("refused");
      if (badRouter.kind !== "refused") throw new Error(JSON.stringify(badRouter));
      if (!("diagnostics" in badRouter)) throw new Error(JSON.stringify(badRouter));
      expect(badRouter.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "KST_TYPE_ERROR",
            fault: "user",
            repair: {
              id: "resolve-type-error",
              params: expect.objectContaining({ tsCode: 2322 }),
            },
          }),
        ]),
      );

      const routerSource = t9pProjectSource(2, "right", "router");
      const routerChanged = await accept(retargetedSource, routerSource);
      expect(routerChanged.work.preparation[0]).toMatchObject({
        mode: "warm",
        changedSourceUnits: 1,
        incrementalOwners: {
          completeSourceRostersScanned: 0,
          completeNfRostersScanned: 0,
          completeCatalogRostersScanned: 0,
        },
      });
      expect(routerChanged.work.preparation[0]!.affectedSourceUnits).toBeGreaterThanOrEqual(2);
      expect(routerChanged.prepared.semanticFacts.queryUseSiteRoot).not.toBe(
        retargeted.prepared.semanticFacts.queryUseSiteRoot,
      );
      expect(routerChanged.prepared.semanticFacts.routerActionUseSiteRoot).not.toBe(
        retargeted.prepared.semanticFacts.routerActionUseSiteRoot,
      );
      expect(routerChanged.gate.assessment.preparedId).toBe(routerChanged.prepared.preparedId);

      const finalSnapshot = current.acceptedSnapshot();
      if (finalSnapshot === null) throw new Error("T9P final snapshot is unavailable");
      const finalSource = await acceptedHistory.readSourcePaths(
        finalSnapshot.accepted,
        routerSource.files.map((file) => file.path),
      );
      if (finalSource.kind !== "loaded") throw new Error(JSON.stringify(finalSource));
      expect(finalSource.files.map(({ path, bytes }) => ({ path, bytes }))).toEqual(
        [...routerSource.files]
          .sort((left, right) => canonicalBytewiseCompare(left.path, right.path))
          .map(({ path, bytes }) => ({ path, bytes })),
      );
    } finally {
      await selection.close();
      await authorities.close?.();
    }
  }, 180_000);

  test("evaluates prepared source facts through the production admission policy", async () => {
    const acceptedHistory = history();
    const current = await host(
      acceptedHistory,
      undefined,
      undefined,
      checkerFactory,
      undefined,
      createProjectAdmissionPolicyV1({ confirmations: true }),
    );
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const first = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (first.kind !== "accepted") throw new Error(JSON.stringify(first));
    const firstSnapshot = current.acceptedSnapshot();
    if (firstSnapshot === null) throw new Error("opening accepted snapshot is unavailable");

    const ordinary = await current.authoring.assess(
      await successorRequest(acceptedHistory, firstSnapshot, 2),
      new AbortController().signal,
    );
    if (ordinary.kind !== "ready") throw new Error(JSON.stringify(ordinary));
    const second = await current.authoring.commit(
      ordinary.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (second.kind !== "accepted") throw new Error(JSON.stringify(second));
    const secondSnapshot = current.acceptedSnapshot();
    if (secondSnapshot === null) throw new Error("successor accepted snapshot is unavailable");
    const currentValue = await acceptedHistory.readSourcePaths(secondSnapshot.accepted, [
      "app/value.tsx",
    ]);
    if (currentValue.kind !== "loaded" || currentValue.files.length !== 1) {
      throw new Error("current value source is unavailable");
    }

    const removal = await current.authoring.assess(
      Object.freeze({
        kind: "project-source" as const,
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: secondSnapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "remove-source-unit" as const,
              path: "app/value.tsx",
              expectedContentHash: currentValue.files[0]!.contentHash,
            }),
          ] as const),
        }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    expect(removal).toMatchObject({ kind: "ready" });
    expect(removal.work.preparation[0]?.policyFacts?.objectRowsProjected ?? 0).toBeGreaterThan(0);
    expect(removal.work.gate[0]?.policyFactRowsRead ?? 0).toBeGreaterThan(0);
  }, 180_000);

  // On the ES module server (this file's default) an inline server function is no named root of
  // the callable analysis; its edges still reach the policy facts, as the interpreted server's
  // generated binding's do (that side: the CRUD fill in `project-template-gate.test.ts`).
  test("asks to confirm an added inline server function that reads currentUser, and nothing for one without such an edge", async () => {
    const derivationContext = context();
    const main = (body: string) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          Object.freeze({
            path: "app/main.tsx",
            kind: "module" as const,
            bytes: E.encode(
              (body.includes("currentUser") ? 'import { currentUser } from "karst/auth";\n' : "") +
                "export default function App() {\n" +
                `  return <main>${body}</main>;\n` +
                "}\n",
            ),
          }),
        ]),
      });
    const inline = (label: string, value: string) =>
      `<button onClick={() => void (async () => {\n    "use server";\n    return ${value};\n  })()}>${label}</button>`;
    const acceptedHistory = history();
    const current = await host(
      acceptedHistory,
      undefined,
      undefined,
      checkerFactory,
      undefined,
      createProjectAdmissionPolicyV1({ confirmations: true }),
    );
    let before = main("");
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: before,
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext,
      }),
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const opened = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
    const assess = async (after: ReturnType<typeof main>) => {
      const basis = current.acceptedSnapshot();
      if (basis === null) throw new Error("accepted snapshot is unavailable");
      const assessed = await current.authoring.assess(
        await sourceChangeBetween(basis, before, after, derivationContext),
        new AbortController().signal,
      );
      before = after;
      return assessed;
    };
    const accept = async (assessed: Awaited<ReturnType<typeof assess>>) => {
      if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") {
        throw new Error(JSON.stringify(assessed));
      }
      const committed = await current.authoring.commit(
        assessed.candidate,
        assessed.kind === "confirmation-required"
          ? Object.freeze({
              assessmentId: assessed.candidate.gate.assessment.assessmentId,
              confirmationId: `inline-${assessed.candidate.gate.assessment.assessmentId}`,
            })
          : undefined,
        new AbortController().signal,
        "agent",
      );
      if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    };
    /** The accepted server artifact's operation callable ids, the ids an open page calls. */
    const acceptedCallableIds = async () => {
      const accepted = acceptedHistory.accepted();
      if (accepted === null) throw new Error("accepted revision required");
      const loaded = await acceptedHistory.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const artifacts = loaded.material.sidecars.filter((sidecar) => sidecar.kind === "artifact");
      const pieceOf = acceptedServerArtifactPieceSource(artifacts);
      const server = artifacts.flatMap((sidecar) => {
        try {
          const decoded = decodeAcceptedServerArtifact(sidecar.bytes, pieceOf);
          return decoded.tenantId === "project-authoring-host" ? [decoded] : [];
        } catch {
          return [];
        }
      });
      if (server.length !== 1) throw new Error(`accepted server artifacts: ${server.length}`);
      return (server[0]!.serverOperations ?? []).map((row) => row.callableId).sort();
    };
    // No external or auth edge: nothing to confirm.
    const plain = await assess(main(inline("Plain", '"plain"')));
    expect(plain.kind, JSON.stringify(plain)).toBe("ready");
    await accept(plain);
    // `currentUser()` is a `calls me` edge the accepted revision's functions do not hold.
    const identity = await assess(
      main(`${inline("Plain", '"plain"')}${inline("Me", "currentUser() !== null")}`),
    );
    expect(identity.kind, JSON.stringify(identity)).toBe("confirmation-required");
    if (identity.kind !== "confirmation-required") throw new Error(JSON.stringify(identity));
    expect(identity.candidate.gate.assessment).toMatchObject({
      outcome: "confirmation-required",
      reasons: ["external-auth-effect-widening"],
    });
    await accept(identity);
    // An edit elsewhere leaves the accepted inline function's edge unchanged: nothing to confirm.
    const relabel = await assess(
      main(`${inline("Plain again", '"plain"')}${inline("Me", "currentUser() !== null")}`),
    );
    expect(relabel.kind, JSON.stringify(relabel)).toBe("ready");
    await accept(relabel);
    const callableIds = await acceptedCallableIds();
    expect(callableIds).toHaveLength(2);
    // An unrelated element inserted before the accepted "Me" button moves its node but keeps its
    // callable id (the owner's second unbound site): the edge is unchanged, nothing to confirm,
    // and the successor serves the same operation ids.
    const inserted = await assess(
      main(
        `${inline("Plain again", '"plain"')}<p>Note</p>${inline("Me", "currentUser() !== null")}`,
      ),
    );
    expect(inserted.kind, JSON.stringify(inserted)).toBe("ready");
    await accept(inserted);
    expect(await acceptedCallableIds()).toEqual(callableIds);
  }, 180_000);

  test("recovers accepted facts and commits a bounded successor with real delivery artifacts", async () => {
    const acceptedHistory = history("serving");
    const openingHost = await host(acceptedHistory);
    const opening = await openingHost.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const uncommittedLookup = await acceptedHistory.lookupAcceptedAssessment(
      opening.candidate.gate.assessment,
    );
    if (uncommittedLookup.kind === "held") throw new Error(JSON.stringify(uncommittedLookup));
    expect(uncommittedLookup.kind).toBe("not-accepted");
    expect(opening.work.preparation[0]?.incrementalOwners).toMatchObject({
      completeSourceRostersScanned: 1,
      completeNfRostersScanned: 1,
      producerCompiles: 2,
      producerEmits: 2,
    });
    const committed = await openingHost.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    if (committed.accepted.deliveryIntentId === undefined) {
      throw new Error("serving acceptance requires a delivery intent");
    }
    expect(
      await acceptedHistory.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: committed.accepted.deliveryIntentId,
      }),
    ).toBe(true);
    const mutableSelector = {
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    };
    const mutablePaths = ["app/value.tsx", "app/missing.tsx", "app/main.tsx"];
    const sourceReadPromise = acceptedHistory.readSourcePaths(mutableSelector, mutablePaths);
    mutableSelector.acceptedRecordId = hashCanonicalId(
      "aprr3_b3:",
      E.encode("retargeted-after-source-read-call"),
    );
    mutablePaths[0] = "app/mutated.tsx";
    const sourceRead = await sourceReadPromise;
    if (sourceRead.kind !== "loaded") throw new Error(JSON.stringify(sourceRead));
    expect(sourceRead.value.acceptedRecordId).toBe(committed.accepted.acceptedRecordId);
    expect(sourceRead.files.map((file) => file.path)).toEqual(["app/main.tsx", "app/value.tsx"]);
    expect(sourceRead.work).toMatchObject({
      sourceBlobsRead: 0,
      nodesRead: 1,
      sourceBlobsHashed: 0,
    });
    expect(sourceRead.work.sourceManifestNodesRead).toBeGreaterThan(0);
    expect(sourceRead.work.bytesRead).toBeGreaterThan(0);
    for (const file of sourceRead.files) {
      expect(await sourceContentHash(file.bytes)).toBe(file.contentHash);
    }
    const detachedBytes = sourceRead.files[0]!.bytes;
    detachedBytes.fill(0);
    expect(await sourceContentHash(sourceRead.files[0]!.bytes)).toBe(
      sourceRead.files[0]!.contentHash,
    );
    const duplicateRead = await acceptedHistory.readSourcePaths(
      {
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
      },
      ["app/main.tsx", "app/main.tsx"],
    );
    expect(duplicateRead.kind).toBe("held");
    expect(duplicateRead.work).toMatchObject({
      sourceBlobsRead: 0,
      sourceManifestNodesRead: 0,
      nodesRead: 0,
      bytesRead: 0,
    });
    const sparsePaths = new Array<string>(1);
    for (const invalidPaths of [sparsePaths, ["app/\ud800.css"]]) {
      const invalidRead = await acceptedHistory.readSourcePaths(
        {
          acceptedRevisionId: committed.accepted.acceptedRevisionId,
          acceptedRecordId: committed.accepted.acceptedRecordId,
        },
        invalidPaths,
      );
      expect(invalidRead.kind).toBe("held");
      expect(invalidRead.work.nodesRead).toBe(0);
    }
    const openingLookup = await acceptedHistory.lookupAcceptedAssessment(
      opening.candidate.gate.assessment,
    );
    expect(openingLookup.kind).toBe("accepted");
    if (openingLookup.kind === "accepted") {
      expect(openingLookup.value.acceptedRecordId).toBe(committed.accepted.acceptedRecordId);
    }
    expect(committed.work.deliveryPublication).toEqual([
      expect.objectContaining({
        phase: "client-materialization",
        attemptsStarted: 1,
        attemptsCompleted: 1,
      }),
      expect.objectContaining({
        phase: "artifact-collection",
        attemptsStarted: 1,
        attemptsCompleted: 1,
      }),
    ]);
    expect(committed.work.deliveryPublication[0]).toMatchObject({
      partitionNodesVisited: expect.any(Number),
      partitionOwnersVisited: expect.any(Number),
      inputModuleBytes: expect.any(Number),
    });
    expect(committed.work.deliveryPublication[0]!.partitionNodesVisited).toBeGreaterThan(0);
    expect(committed.work.deliveryPublication[0]!.partitionOwnersVisited).toBeGreaterThan(0);
    expect(committed.work.deliveryPublication[0]!.inputModuleBytes).toBeGreaterThan(0);

    const loaded = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    });
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    const artifacts = loaded.material.sidecars.filter((sidecar) => sidecar.kind === "artifact");
    expect(artifacts.length).toBeGreaterThanOrEqual(4);
    expect(artifacts.every((sidecar) => hashCanonicalId("b3:", sidecar.bytes) === sidecar.id)).toBe(
      true,
    );
    const pieceOf = acceptedServerArtifactPieceSource(artifacts);
    const server = artifacts.flatMap((sidecar) => {
      try {
        const decoded = decodeAcceptedServerArtifact(sidecar.bytes, pieceOf);
        return decoded.tenantId === "project-authoring-host" ? [decoded] : [];
      } catch {
        return [];
      }
    });
    expect(server).toHaveLength(1);
    expect(server[0]!.serverRecordId).toBeUndefined();

    const terminalSnapshot = openingHost.acceptedSnapshot();
    if (terminalSnapshot === null) throw new Error("accepted terminal snapshot required");
    expect(await openingHost.inspection(terminalSnapshot)).toEqual({ kind: "available" });
    const retained = await openingHost.acceptedNormProject(terminalSnapshot);
    if (retained.kind !== "available") throw new Error(`retained inspection is ${retained.kind}`);
    expect(retained.snapshot).toEqual(terminalSnapshot);
    expect(retained.project.files.map((file) => file.path)).toEqual([
      "app/main.tsx",
      "app/value.tsx",
    ]);
    expect(
      await openingHost.inspection(
        Object.freeze({
          ...terminalSnapshot,
          derivationContextId: hashCanonicalId("dc1_b3:", E.encode("foreign-inspection-context")),
        }),
      ),
    ).toEqual({ kind: "stale" });
    const loadAcceptedRevision = acceptedHistory.loadAcceptedRevision.bind(acceptedHistory);
    // Each load's returned work, which the recovery must report as its material work row.
    const loadWork: unknown[] = [];
    const heldLoad = vi
      .spyOn(acceptedHistory, "loadAcceptedRevision")
      .mockImplementation(async (selector) => {
        const result = await loadAcceptedRevision(selector);
        loadWork.push(result.work);
        return result.kind !== "loaded"
          ? result
          : Object.freeze({
              kind: "held" as const,
              diagnostics: Object.freeze([
                Object.freeze({
                  code: "KST_AUTHORING_COORDINATION_FAILED" as const,
                  fault: "system" as const,
                  repair: Object.freeze({
                    id: "report-system-fault",
                    params: Object.freeze({
                      component: "accepted-history-input",
                      reason: "malformed-input",
                    }),
                  }),
                }),
              ] as const),
              work: result.work,
            });
      });
    const heldRecovery = await (
      await host(acceptedHistory)
    ).recovery.recoverAccepted(
      {
        snapshot: terminalSnapshot,
        derivationContext: context(),
        reason: "accepted-facts-missing",
      },
      new AbortController().signal,
    );
    expect(heldRecovery.outcome.kind).toBe("held");
    // The held load's own work is reported (its material is retained, so it read no row).
    expect(loadWork).not.toHaveLength(0);
    expect(
      heldRecovery.work.history
        .filter((row) => row.phase === "preparation-material")
        .map((row) => row.work),
    ).toEqual(loadWork);
    heldLoad.mockRestore();
    loadWork.length = 0;

    const cancelledController = new AbortController();
    const cancelledLoad = vi
      .spyOn(acceptedHistory, "loadAcceptedRevision")
      .mockImplementation(async (selector) => {
        const result = await loadAcceptedRevision(selector);
        loadWork.push(result.work);
        cancelledController.abort();
        return result;
      });
    const cancelledRecovery = await (
      await host(acceptedHistory)
    ).recovery.recoverAccepted(
      {
        snapshot: terminalSnapshot,
        derivationContext: context(),
        reason: "accepted-facts-missing",
      },
      cancelledController.signal,
    );
    expect(cancelledRecovery.outcome.kind).toBe("cancelled");
    expect(loadWork).not.toHaveLength(0);
    expect(
      cancelledRecovery.work.history
        .filter((row) => row.phase === "preparation-material")
        .map((row) => row.work),
    ).toEqual(loadWork);
    cancelledLoad.mockRestore();

    const materialLoads = vi.spyOn(acceptedHistory, "loadAcceptedRevision");
    const recoveredHost = await host(acceptedHistory);
    const snapshot = recoveredHost.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted snapshot required");
    expect(await recoveredHost.inspection(snapshot)).toEqual({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
    expect(await recoveredHost.acceptedAuthoredSiteRoster(snapshot)).toEqual({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
    const recovery = await recoveredHost.recovery.recoverAccepted(
      {
        snapshot,
        derivationContext: context(),
        reason: "accepted-facts-missing",
      },
      new AbortController().signal,
    );
    expect(recovery.outcome.kind).toBe("recovered");
    const recoveryMaterialWork = recovery.work.history.filter(
      (row) => row.phase === "preparation-material",
    );
    expect(recoveryMaterialWork.length).toBeGreaterThanOrEqual(materialLoads.mock.calls.length);
    expect(
      recoveryMaterialWork.reduce(
        (total, row) => total + row.work.analysisPagesRead + row.work.analysisPagesReused,
        0,
      ),
    ).toBe(0);
    expect(recovery.work.history).toHaveLength(recoveryMaterialWork.length);
    expect(recovery.work.preparation[0]?.incrementalOwners).toMatchObject({
      completeSourceRostersScanned: expect.any(Number),
      completeNfRostersScanned: expect.any(Number),
      producerCompiles: expect.any(Number),
      producerEmits: expect.any(Number),
    });
    expect(recovery.work.preparation[0]!.incrementalOwners!.producerCompiles).toBeGreaterThan(0);
    expect(recovery.work.preparation[0]!.incrementalOwners!.producerEmits).toBeGreaterThan(0);
    expect((await recoveredHost.inspection(snapshot)).kind).toBe("available");
    const recoveredRoster = await recoveredHost.acceptedAuthoredSiteRoster(snapshot);
    expect(recoveredRoster.kind).toBe("available");
    if (recoveredRoster.kind !== "available") throw new Error(JSON.stringify(recoveredRoster));
    expect(recoveredRoster.roster.head).toEqual(snapshot.head);
    expect(recoveredRoster.roster.rosterId).toBe(
      acceptedHistory.accepted()!.authoredSites.rosterId,
    );
    const recoveryHistorySnapshot = JSON.stringify(recovery.work.history);
    expect(
      recovery.work.history.every((row) => Object.isFrozen(row) && Object.isFrozen(row.work)),
    ).toBe(true);

    const successor = await recoveredHost.authoring.assess(
      await successorRequest(acceptedHistory, snapshot, 2),
      new AbortController().signal,
    );
    if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
    expect(JSON.stringify(recovery.work.history)).toBe(recoveryHistorySnapshot);
    expect(
      successor.work.history
        .filter((row) => row.phase === "preparation-material")
        .reduce(
          (total, row) => total + row.work.analysisPagesRead + row.work.analysisPagesReused,
          0,
        ),
    ).toBe(0);
    expect(successor.work.preparation[0]?.mode).toBe("warm");
    expect(successor.work.preparation[0]?.incrementalOwners?.completeSourceRostersScanned).toBe(0);
    expect(successor.work.preparation[0]?.incrementalOwners?.completeNfRostersScanned).toBe(0);
    expect(successor.work.preparation[0]?.incrementalOwners?.producerCompiles).toBeGreaterThan(0);
    expect(successor.work.preparation[0]?.incrementalOwners?.producerEmits).toBeGreaterThan(0);
    const advanced = await recoveredHost.authoring.commit(
      successor.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (advanced.kind !== "accepted") throw new Error(JSON.stringify(advanced));
    expect(advanced.work.deliveryPublication.map((row) => row.phase)).toEqual([
      "client-materialization",
      "artifact-collection",
    ]);
    expect((await recoveredHost.inspection(snapshot)).kind).toBe("stale");
    const retainedOpening = await acceptedHistory.lookupAcceptedAssessment(
      opening.candidate.gate.assessment,
    );
    expect(retainedOpening.kind).toBe("accepted");
    if (retainedOpening.kind === "accepted") {
      expect(retainedOpening.value.acceptedRecordId).toBe(committed.accepted.acceptedRecordId);
    }
    const root = historyRoots.get(acceptedHistory);
    if (root === undefined) throw new Error("history durability root is unavailable");
    const coldHistory = openFileAcceptedProjectHistory(root).history;
    const coldLookup = await coldHistory.lookupAcceptedAssessment(
      opening.candidate.gate.assessment,
    );
    expect(coldLookup.kind).toBe("accepted");
    if (coldLookup.kind === "accepted") {
      expect(coldLookup.value.acceptedRecordId).toBe(committed.accepted.acceptedRecordId);
    }
    const coldSourceRead = await coldHistory.readSourcePaths(
      {
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
      },
      ["app/value.tsx", "app/deleted.tsx"],
    );
    if (coldSourceRead.kind !== "loaded") throw new Error(JSON.stringify(coldSourceRead));
    expect(coldSourceRead.files).toHaveLength(1);
    expect(new TextDecoder().decode(coldSourceRead.files[0]!.bytes)).toContain("<span>1</span>");
    expect(coldSourceRead.files[0]!.contentHash).toBe(
      await sourceContentHash(coldSourceRead.files[0]!.bytes),
    );
    expect(
      coldSourceRead.work.sourceBlobsRead + coldSourceRead.work.nodesRead,
    ).toBeGreaterThanOrEqual(1);
  }, 180_000);

  test("retains an authentic final publication and reuses unchanged runtime artifact verification", async () => {
    const acceptedHistory = history("serving");
    const installedRuntimeAuthority = Object.freeze({
      ...TEST_INSTALLED_RUNTIME_AUTHORITY,
    });
    const publication = createFinalProjectPublicationBuilderV2({
      // Production session authorities always carry the final style authority; the builder
      // prepares the release's program style archive with it.
      authorities: async () =>
        ({
          styleAuthority: productionStyleEngineAuthority(
            styleCompileNativeAuthority(),
            STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
          ),
          finalStyle: {
            native: styleCompileNativeAuthority(),
            admitted: hostStyleAdmitted,
            catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
          },
        }) as never,
      installedRuntimeAuthority,
    });
    const current = await host(acceptedHistory, undefined, undefined, checkerFactory, publication);
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: publicationProjectSource(),
        assets: Object.freeze({
          revision: 1 as const,
          assets: Object.freeze([
            Object.freeze({
              path: "app/style-logo.png",
              bytes: Uint8Array.from(GATE_D_PNG),
            }),
            Object.freeze({
              path: "public/logo.png",
              bytes: Uint8Array.from(GATE_D_PNG),
            }),
          ]),
        }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    // Both commits are counted as production runs them: KARST_REUSE_ASSERT rehashes each
    // artifact piece on commit (`history.ts`, the artifact piece id check).
    vi.stubEnv("KARST_REUSE_ASSERT", "");
    const openingDigest = vi.spyOn(hashing, "hashCanonicalId");
    const committed = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    const openingDigests = openingDigest.mock.results.map((result) => result.value);
    openingDigest.mockRestore();
    vi.unstubAllEnvs();
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    expect(committed.work.deliveryPublication.map((row) => row.phase)).toEqual([
      "client-materialization",
      "artifact-collection",
    ]);

    const loaded = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    });
    if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
      throw new Error("accepted final publication material is unavailable");
    }
    if (
      committed.accepted.deliveryIntentId === undefined ||
      !(await acceptedHistory.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: committed.accepted.deliveryIntentId,
      }))
    ) {
      throw new Error("opening final publication delivery was not completed");
    }
    const ecosystem = loaded.material.deliveryIntent.ecosystem;
    if (ecosystem === undefined) throw new Error("accepted ecosystem identities are unavailable");
    // The opening acquires and validates the installed runtime epoch once: the frozen
    // client-library file's manifest digest covers the runtime module's bytes, so the module's
    // own id is not hashed again (publication-frozen.test.ts refuses a changed byte). History
    // keeps the issuer-bound sidecar arrays by reference without hashing them again, and the
    // ecosystem owner is already compiler-verified, so neither id is hashed here.
    expect({
      runtime: openingDigests.filter((id) => id === ecosystem.baseClientLibraryHash).length,
      ecosystem: openingDigests.filter((id) => id === ecosystem.ecosystemModuleHash).length,
    }).toEqual({ runtime: 0, ecosystem: 0 });
    const retained = await retainedProjectPublicationFromAcceptedRevision({
      loaded,
      intent: loaded.material.deliveryIntent,
    });
    expect(retained.checkpoint).toMatchObject({
      revision: 6,
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      projectId: committed.accepted.head.projectId,
      projectAssetManifestId: committed.accepted.projectAssetManifestId,
      sourceTarget: loaded.material.deliveryIntent.sourceTarget,
    });
    expect(retained.receipt.stylesheetGraph.selectedEntries).toEqual(["app/styles.css"]);
    expect(retained.receipt.clientImageId).toBe(loaded.material.deliveryIntent.clientArtifactId);
    if (retained.receipt.coldModule === null)
      throw new Error("retained cold module is unavailable");
    const client = retained.material.files.find(
      (file) => file.role === "client-module" && file.digest === retained.receipt.coldModule!.hash,
    );
    const server = retained.material.files.find((file) => file.role === "server-artifact");
    const publicAsset = retained.material.files.find((file) => file.servedPath === "/logo.png");
    const css = retained.material.files.find(
      (file) =>
        file.role === "browser-asset" &&
        file.storageKey.startsWith("assets/style.") &&
        file.storageKey.endsWith(".css"),
    );
    const cssText =
      css === undefined ? "" : new TextDecoder().decode(projectPublishedFileBytes(css));
    expect(cssText).toContain(".nested");
    const emittedAsset = retained.material.files.find(
      (file) => file.servedPath.startsWith("/__karst/style/") && cssText.includes(file.servedPath),
    );
    if (emittedAsset === undefined)
      throw new Error(
        JSON.stringify({
          cssText,
          routes: retained.material.files
            .filter((file) => file.servedPath.startsWith("/__karst/style/"))
            .map((file) => file.servedPath),
        }),
      );
    expect(
      client === undefined ? undefined : hashCanonicalId("b3:", projectPublishedFileBytes(client)),
    ).toBe(retained.receipt.coldModule.hash);
    if (server === undefined) throw new Error("retained server artifact is unavailable");
    const pieceOf = acceptedServerArtifactPieceSource(
      retained.material.files
        .filter((file) => file.role === "server-piece")
        .map((file) => ({ id: file.digest, bytes: projectServerPieceBytes(file) })),
    );
    expect(decodeAcceptedServerArtifact(projectPublishedFileBytes(server), pieceOf).tenantId).toBe(
      "project-authoring-host",
    );
    expect(emittedAsset.servedPath).toContain("/__karst/style/");
    expect(publicAsset === undefined ? undefined : projectPublishedFileBytes(publicAsset)).toEqual(
      GATE_D_PNG,
    );
    expect(projectPublishedFileBytes(emittedAsset!)).toEqual(GATE_D_PNG);

    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("opening publication snapshot is unavailable");
    const prior = loaded.material.source.files.find((file) => file.path === "app/value.tsx");
    const next = publicationProjectSource(2).files.find((file) => file.path === "app/value.tsx");
    if (prior === undefined || next === undefined)
      throw new Error("publication successor source is unavailable");
    const successor = await current.authoring.assess(
      Object.freeze({
        kind: "project-source" as const,
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: snapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "replace-source-unit" as const,
              path: prior.path,
              expectedContentHash: await sourceContentHash(prior.bytes),
              source: Uint8Array.from(next.bytes),
            }),
          ] as const),
        }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
    vi.stubEnv("KARST_REUSE_ASSERT", "");
    const successorDigest = vi.spyOn(hashing, "hashCanonicalId");
    const advanced = await current.authoring.commit(
      successor.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    const successorDigests = successorDigest.mock.results.map((result) => result.value);
    successorDigest.mockRestore();
    vi.unstubAllEnvs();
    if (advanced.kind !== "accepted") throw new Error(JSON.stringify(advanced));
    // The unchanged installed runtime and ecosystem files reuse their verified content ids.
    expect({
      runtime: successorDigests.filter((id) => id === ecosystem.baseClientLibraryHash).length,
      ecosystem: successorDigests.filter((id) => id === ecosystem.ecosystemModuleHash).length,
    }).toEqual({ runtime: 0, ecosystem: 0 });
  }, 180_000);

  test("an async materialization failure reports attempted work and writes no WAL record", async () => {
    const acceptedHistory = history();
    const current = await host(acceptedHistory);
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    MATERIALIZATION.fail = true;
    const failed = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    expect(failed).toMatchObject({ kind: "held", stage: "publication" });
    expect(failed.work.deliveryPublication).toEqual([
      {
        phase: "client-materialization",
        attemptsStarted: 1,
        attemptsCompleted: 0,
        artifactCount: 0,
        artifactBytes: 0,
        partitionNodesVisited: 0,
        partitionOwnersVisited: 0,
        inputModuleBytes: 0,
      },
    ]);
    expect(acceptedHistory.accepted()).toBeNull();
  }, 180_000);

  test("records a successor that adds a public asset through the preparer and reopens its exact bytes", async () => {
    const acceptedHistory = history();
    const root = historyRoots.get(acceptedHistory)!;
    const current = await host(acceptedHistory, await persistedEcosystemBuilder());
    const signal = new AbortController().signal;
    const source = styledProjectSource("p-4", 1);
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source,
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const h1 = await current.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (h1.kind !== "accepted") throw new Error(JSON.stringify(h1));

    // The watched workspace saves a new `public/` file: a successor whose asset delta adds it.
    const added = Object.freeze({ path: "public/added.png", bytes: Uint8Array.from(GATE_D_PNG) });
    const acknowledged = await savedWorkspaceRevision(source, 0);
    const edited = await savedWorkspaceRevision(source, 1, undefined, [added]);
    const successor = await current.authoring.assess(
      Object.freeze({
        kind: "native-reconciliation" as const,
        workspaceRevision: edited,
        candidateKey: Object.freeze({
          head: h1.accepted.head as never,
          workspace: edited.ref,
          derivationFingerprint: "project-authoring-host-successor-asset",
        }),
        contentAcknowledgement: canonicalProjectContentAcknowledgement({
          revision: 2,
          attachmentId: acknowledged.ref.attachmentId,
          workspace: acknowledged.ref,
          head: h1.accepted.head,
          sources: acknowledged.sources.map((row) =>
            Object.freeze({
              canonicalPath: row.canonicalPath,
              contentHash: row.contentHash,
              blobRef: `source:${row.canonicalPath}`,
            }),
          ),
          assets: Object.freeze([]),
          observationProof: Object.freeze({ adapter: "project-authoring-host-test", cursor: "h1" }),
        }),
        acknowledgedSources: acknowledged.sources,
        acknowledgedAssets: acknowledged.assets,
        sourceObservation: Object.freeze({
          kind: "newer-saved-revision" as const,
          workspace: edited.ref,
          acknowledgementRevision: acknowledged.ref,
          proof: Object.freeze({ adapter: "project-authoring-host-test", cursor: "h1-local" }),
        }),
        derivationContext: context(),
      }),
      signal,
    );
    if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
    const request = successor.candidate.prepared.occurrenceRequest;
    if (request.kind !== "successor") throw new Error("expected a successor request");
    // The request names the added asset by reference; history takes its bytes from the request.
    expect(request.assetDelta.mutations).toEqual([
      {
        path: added.path,
        before: null,
        after: {
          contentId: projectAssetContentIdV1(added.bytes),
          byteLength: added.bytes.byteLength,
          mimeType: "image/png",
        },
      },
    ]);
    const h2 = await current.authoring.commit(successor.candidate, undefined, signal, "agent");
    if (h2.kind !== "accepted") throw new Error(JSON.stringify(h2));
    expect(h2.accepted.projectAssetManifestId).not.toBe(h1.accepted.projectAssetManifestId);
    await current.flushAnalysisSnapshot();
    await acceptedHistory.close();

    const cold = openFileAcceptedProjectHistory(root).history;
    const recovered = await cold.recover();
    if (recovered.kind !== "recovered") throw new Error(JSON.stringify(recovered));
    const loaded = await cold.loadAcceptedRevision({
      acceptedRevisionId: h2.accepted.acceptedRevisionId,
      acceptedRecordId: h2.accepted.acceptedRecordId,
    });
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(loaded.material.assets.assets.map((asset) => asset.path)).toEqual([added.path]);
    expect(
      Buffer.from(loaded.material.assets.assets[0]!.bytes).equals(Buffer.from(added.bytes)),
    ).toBe(true);
    await cold.close();
  }, 180_000);

  test("records one save of two 15 MB assets once each: the history grows by about 30 MB", async () => {
    const acceptedHistory = history();
    const root = historyRoots.get(acceptedHistory)!;
    const current = await host(acceptedHistory, await persistedEcosystemBuilder());
    const signal = new AbortController().signal;
    /** An incompressible PNG: its signature and IHDR tag, then xorshift bytes the store keeps raw. */
    const png = (path: string, seed: number) => {
      const bytes = new Uint8Array(15_000_000);
      let state = seed;
      for (let index = 0; index < bytes.length; index += 1) {
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        bytes[index] = state & 0xff;
      }
      bytes.set([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
      ]);
      return Object.freeze({ path, bytes });
    };
    const big = [png("public/a.png", 1), png("public/b.png", 2)];
    /** The bytes of every file under the history root. */
    const storeBytes = (): number =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0);
    const before = storeBytes();

    // One first save holds both assets. Each is its own history object; the request, the
    // prepared revision and the serving publication name them by content id.
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: styledProjectSource("p-4", 1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze(big) }),
        derivationContext: context(),
      }),
      signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const committed = await current.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const loaded = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    });
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(
      loaded.material.assets.assets.map((asset, index) =>
        Buffer.from(asset.bytes).equals(Buffer.from(big[index]!.bytes)),
      ),
    ).toEqual([true, true]);
    await current.flushAnalysisSnapshot();
    await acceptedHistory.close();
    // 30 MB of assets, held once: not 60 (a serving publication piece per file) or 90 (also in
    // the request sidecar).
    const growth = storeBytes() - before;
    expect(growth).toBeGreaterThan(30_000_000);
    expect(growth).toBeLessThan(36_000_000);
  }, 180_000);

  test("cold native recovery retains exact styled H1 and H2 roles for a disjoint workspace edit", async () => {
    const acceptedHistory = history();
    const ecosystem = await persistedEcosystemBuilder();
    const current = await host(acceptedHistory, ecosystem);
    const h1Assessment = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: styledProjectSource("p-4", 1),
        assets: Object.freeze({
          revision: 1 as const,
          assets: Object.freeze([
            Object.freeze({
              path: "public/logo.png",
              bytes: Uint8Array.from(GATE_D_PNG),
            }),
          ]),
        }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (h1Assessment.kind !== "ready") throw new Error(JSON.stringify(h1Assessment));
    const h1Commit = await current.authoring.commit(
      h1Assessment.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (h1Commit.kind !== "accepted" || h1Commit.accepted.styleRoot === undefined) {
      throw new Error("styled H1 was not accepted");
    }
    const h1Snapshot = current.acceptedSnapshot();
    if (h1Snapshot === null) throw new Error("styled H1 snapshot is unavailable");
    const h1Loaded = await acceptedHistory.loadAcceptedRevision(h1Snapshot.accepted);
    if (h1Loaded.kind !== "loaded" || h1Loaded.material.stylePublication === undefined) {
      throw new Error("styled H1 publication is unavailable");
    }
    const h1Main = h1Loaded.material.source.files.find((file) => file.path === "app/main.tsx");
    const h2Main = styledProjectSource("p-4 grid", 1).files.find(
      (file) => file.path === "app/main.tsx",
    );
    if (h1Main === undefined || h2Main === undefined)
      throw new Error("styled main source is unavailable");
    const h2Assessment = await current.authoring.assess(
      Object.freeze({
        kind: "project-source" as const,
        change: Object.freeze({
          kind: "source-change" as const,
          version: 1 as const,
          basis: h1Snapshot,
          changes: Object.freeze([
            Object.freeze({
              operation: "replace-source-unit" as const,
              path: h1Main.path,
              expectedContentHash: await sourceContentHash(h1Main.bytes),
              source: h2Main.bytes,
            }),
          ] as const),
        }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (h2Assessment.kind !== "ready") throw new Error(JSON.stringify(h2Assessment));
    expect(h2Assessment.candidate.prepared.style?.candidateAdditions).toEqual(["grid"]);
    const h2Commit = await current.authoring.commit(
      h2Assessment.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (h2Commit.kind !== "accepted" || h2Commit.accepted.styleRoot === undefined) {
      throw new Error("styled H2 was not accepted");
    }
    const h2Loaded = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: h2Commit.accepted.acceptedRevisionId,
      acceptedRecordId: h2Commit.accepted.acceptedRecordId,
    });
    if (h2Loaded.kind !== "loaded" || h2Loaded.material.stylePublication === undefined) {
      throw new Error("styled H2 publication is unavailable");
    }
    const h1Style = acceptedStyleIds(h1Loaded.material.stylePublication);
    const h2Style = acceptedStyleIds(h2Loaded.material.stylePublication);
    expect(h1Style.acceptedStyleStateId).toBe(h1Commit.accepted.styleRoot.acceptedStyleStateId);
    expect(h2Style.acceptedStyleStateId).toBe(h2Commit.accepted.styleRoot.acceptedStyleStateId);
    expect(h2Style.accumulatorId).not.toBe(h1Style.accumulatorId);

    // The acknowledgement generation is the history generation that owns H1;
    // the captured edit is its exact newer workspace successor.
    const acknowledgedWorkspace = await savedWorkspaceRevision(
      styledProjectSource("p-4", 1),
      0,
      GATE_D_PNG,
    );
    const editedWorkspace = await savedWorkspaceRevision(
      styledProjectSource("p-4", 9),
      1,
      GATE_D_PNG,
    );
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: acknowledgedWorkspace.ref.attachmentId,
      workspace: acknowledgedWorkspace.ref,
      head: h1Commit.accepted.head,
      sources: acknowledgedWorkspace.sources.map((source) =>
        Object.freeze({
          canonicalPath: source.canonicalPath,
          contentHash: source.contentHash,
          blobRef: `source:${source.canonicalPath}`,
        }),
      ),
      assets: Object.freeze(
        acknowledgedWorkspace.assets.map((asset) =>
          Object.freeze({
            path: asset.path,
            contentId: asset.contentId,
            byteLength: asset.byteLength,
            mimeType: asset.mimeType,
            blobRef: `asset:${asset.path}`,
          }),
        ),
      ),
      observationProof: Object.freeze({ adapter: "project-authoring-host-test", cursor: "h1" }),
    });
    const nativeRequest = Object.freeze({
      kind: "native-reconciliation" as const,
      workspaceRevision: editedWorkspace,
      candidateKey: Object.freeze({
        head: h2Commit.accepted.head as never,
        workspace: editedWorkspace.ref,
        derivationFingerprint: "project-authoring-host-native-recovery",
      }),
      contentAcknowledgement: acknowledgement,
      acknowledgedSources: acknowledgedWorkspace.sources,
      acknowledgedAssets: acknowledgedWorkspace.assets,
      sourceObservation: Object.freeze({
        kind: "newer-saved-revision" as const,
        workspace: editedWorkspace.ref,
        acknowledgementRevision: acknowledgedWorkspace.ref,
        proof: Object.freeze({ adapter: "project-authoring-host-test", cursor: "h2-local" }),
      }),
      derivationContext: context(),
    });

    const root = historyRoots.get(acceptedHistory);
    if (root === undefined) throw new Error("history durability root is unavailable");
    const coldHistory = openFileAcceptedProjectHistory(root).history;
    const coldRecovered = await coldHistory.recover();
    if (coldRecovered.kind !== "recovered" || coldRecovered.accepted === null) {
      throw new Error("cold styled history did not recover");
    }
    const materialLoads = vi.spyOn(coldHistory, "loadAcceptedRevision");
    const endpointLoads = vi.spyOn(coldHistory, "loadAcceptedTransitionEndpoint");
    const cold = await host(coldHistory, ecosystem);
    const recovery = await cold.recovery.recoverNative(
      {
        request: nativeRequest,
        reason: "acknowledged-content-facts-missing",
      },
      new AbortController().signal,
    );
    if (recovery.outcome.kind !== "recovered") {
      throw new Error(JSON.stringify(recovery.outcome));
    }
    expect(recovery.outcome).toMatchObject({
      kind: "recovered",
      facts: {
        kind: "native-reconciliation",
        acceptedFacts: {
          derivationContextId: context().id,
        },
        acknowledgedContentFacts: {
          derivationContextId: context().id,
        },
      },
    });
    if (recovery.outcome.facts.kind !== "native-reconciliation") {
      throw new Error("native recovery returned an accepted-only fact basis");
    }
    expect(recovery.outcome.facts.acceptedFacts.projectFactSnapshotId).not.toBe(
      recovery.outcome.facts.acknowledgedContentFacts.projectFactSnapshotId,
    );
    const materialSelectors = materialLoads.mock.calls.map(
      ([selector]) => selector.acceptedRecordId,
    );
    expect(
      materialSelectors.filter((id) => id === h1Commit.accepted.acceptedRecordId),
    ).toHaveLength(1);
    // One load per accepted revision within a preparation (the host memoizes by selector).
    expect(
      materialSelectors.filter((id) => id === h2Commit.accepted.acceptedRecordId),
    ).toHaveLength(1);
    expect(endpointLoads).toHaveBeenCalledTimes(1);
    expect(endpointLoads.mock.calls[0]![0]).toEqual({
      head: h1Commit.accepted.head,
      sourceManifestId: h1Commit.accepted.sourceManifestId,
      projectAssetManifestId: h1Commit.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: h1Commit.accepted.normalizedProjectRevisionId,
      acceptedRevisionId: h1Commit.accepted.acceptedRevisionId,
    });
    const recoveryMaterialWork = recovery.work.history.filter(
      (row) => row.phase === "preparation-material",
    );
    const recoveryNativeBasisWork = recovery.work.history.filter(
      (row) => row.phase === "native-basis",
    );
    expect(recoveryMaterialWork.length).toBeGreaterThanOrEqual(
      materialLoads.mock.calls.length + endpointLoads.mock.calls.length,
    );
    expect(
      recoveryMaterialWork.reduce(
        (total, row) => total + row.work.analysisPagesRead + row.work.analysisPagesReused,
        0,
      ),
    ).toBe(0);
    expect(recoveryNativeBasisWork).toHaveLength(1);
    expect(recovery.work.history).toHaveLength(
      recoveryMaterialWork.length + recoveryNativeBasisWork.length,
    );
    expect(recovery.work.nativeInput).toHaveLength(1);
    expect(recovery.work.nativeInput[0]).toMatchObject({ phase: "recovery" });
    expect(recovery.work.nativeInput[0]!.capture.sourceUnitsEnumerated).toBeGreaterThan(0);
    expect(recovery.work.nativeInput[0]!.acknowledgedInput.sourceUnitsEnumerated).toBeGreaterThan(
      0,
    );

    expect(await cold.inspection(cold.acceptedSnapshot()!)).toEqual({ kind: "available" });

    // Catch-up recovery opens no checker; the native edit opens it over the head and checks twice.
    expect(
      recovery.work.preparation.flatMap((row) => row.installedChecker?.startups ?? []),
    ).toEqual([]);
    const reconciled = await cold.authoring.assess(nativeRequest, new AbortController().signal);
    if (reconciled.kind !== "ready") throw new Error(JSON.stringify(reconciled));
    expect(reconciled.work.preparation[0]?.installedChecker?.startups).toHaveLength(1);
    expect(reconciled.work.preparation[0]?.installedChecker?.checks).toHaveLength(2);
    expect(reconciled.candidate.nativeContent).toEqual({
      workspace: editedWorkspace.ref,
      disposition: "install-required",
    });
    expect(reconciled.candidate.prepared.occurrenceRequest.kind).toBe("successor");
    if (reconciled.candidate.prepared.occurrenceRequest.kind !== "successor") return;
    expect(
      reconciled.candidate.prepared.occurrenceRequest.sourceDelta.mutations.map(
        (mutation) => mutation.path,
      ),
    ).toEqual(["app/value.tsx"]);
    expect(reconciled.candidate.prepared.style).toMatchObject({
      acceptedAccumulatorId: h2Style.accumulatorId,
      prospectiveAccumulatorId: h2Style.accumulatorId,
      artifactId: h2Style.artifactId,
      candidateAdditions: [],
    });
    expect([h1Style.acceptedStyleStateId, h2Style.acceptedStyleStateId]).not.toContain(
      reconciled.candidate.prepared.style?.acceptedStyleStateId,
    );

    const nativeRoot = mkdtempSync(join(tmpdir(), "karst-project-authoring-native-"));
    roots.push(nativeRoot);
    for (const source of editedWorkspace.sources) {
      const target = join(nativeRoot, source.canonicalPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source.bytes);
    }
    for (const asset of editedWorkspace.assets) {
      const target = join(nativeRoot, asset.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, asset.bytes);
    }
    let generation = 0;
    const nativeLease = Object.freeze({
      attachmentId: acknowledgedWorkspace.ref.attachmentId,
      bindingIncarnation: 2,
      roots: Object.freeze([{ realPath: nativeRoot, projectPathPrefix: "" }]),
      token: "project-authoring-host-native-restart",
      nextGeneration: () => ++generation,
      release: vi.fn(async () => {}),
    });
    const blobs = new MemoryProjectContentBlobStore();
    const acknowledgementAuthority = new MemoryProjectContentAcknowledgementStore(blobs);
    let failAcknowledgementAdvance = false;
    const acknowledgements = Object.freeze({
      load: (attachmentId: string) => acknowledgementAuthority.load(attachmentId),
      advance: (
        expected: Parameters<typeof acknowledgementAuthority.advance>[0],
        next: Parameters<typeof acknowledgementAuthority.advance>[1],
      ) =>
        failAcknowledgementAdvance
          ? Promise.reject(new Error("injected post-install acknowledgement failure"))
          : acknowledgementAuthority.advance(expected, next),
    });
    const acknowledgedSources = await Promise.all(
      acknowledgedWorkspace.sources.map(async (source) => {
        const stored = await blobs.put(source.bytes);
        return Object.freeze({
          canonicalPath: source.canonicalPath,
          contentHash: source.contentHash,
          blobRef: stored.blobRef,
        });
      }),
    );
    const acknowledgedAssets = await Promise.all(
      acknowledgedWorkspace.assets.map(async (asset) => {
        const stored = await blobs.put(asset.bytes);
        return Object.freeze({
          path: asset.path,
          contentId: asset.contentId,
          byteLength: asset.byteLength,
          mimeType: asset.mimeType,
          blobRef: stored.blobRef,
        });
      }),
    );
    const durableAcknowledgement = canonicalProjectContentAcknowledgement({
      ...acknowledgement,
      sources: Object.freeze(acknowledgedSources),
      assets: Object.freeze(acknowledgedAssets),
    });
    expect(await acknowledgementAuthority.advance(null, durableAcknowledgement)).toEqual({
      kind: "advanced",
    });

    const bindingHistory = openFileAcceptedProjectHistory(root).history;
    const bindingRecovery = await bindingHistory.recover();
    if (bindingRecovery.kind !== "recovered" || bindingRecovery.accepted === null) {
      throw new Error("native binding history did not recover");
    }
    const bindingHost = await host(bindingHistory, ecosystem);
    const binding = createNativeWorkspaceBindingV2({
      lease: nativeLease,
      snapshotter: createPortableSavedWorkspaceSnapshotterV2({ lease: nativeLease }),
      authoring: bindingHost.authoring,
      recovery: bindingHost.recovery,
      async acceptedSnapshot() {
        const accepted = bindingHistory.accepted();
        return accepted === null
          ? null
          : Object.freeze({
              accepted,
              derivationContext: context(),
            });
      },
      acknowledgements,
      contentBlobs: blobs,
    });

    const restarted = await binding.start();

    expect(restarted).toMatchObject({
      phase: "acknowledgement-required",
      workspace: {
        attachmentId: acknowledgedWorkspace.ref.attachmentId,
        bindingIncarnation: 2,
        generation: 1,
      },
      accepted: { head: { seq: h2Commit.accepted.head.seq + 1 } },
      acknowledgement: durableAcknowledgement,
      work: {
        recovery: [
          expect.objectContaining({
            nativeInput: [expect.objectContaining({ phase: "recovery" })],
          }),
        ],
        authoring: [expect.any(Object), expect.any(Object)],
      },
    });
    expect(restarted.diagnostics).toEqual([
      {
        kind: "native-install-required",
        expectedWorkspaceRevision: restarted.workspace,
      },
    ]);
    expect(new TextDecoder().decode(readFileSync(join(nativeRoot, "app/value.tsx")))).toContain(
      "<span>9</span>",
    );
    expect(await acknowledgements.load(durableAcknowledgement.attachmentId)).toEqual(
      durableAcknowledgement,
    );

    const h3Accepted = bindingHistory.accepted();
    if (h3Accepted === null) throw new Error("native H3 acceptance is unavailable");
    const realInstaller = createBoundedLocalDogfoodContentInstaller({ lease: nativeLease });
    const installer = Object.freeze({ install: vi.fn(realInstaller.install) });
    const deliveryWork: Readonly<Record<string, number>>[] = [];
    const delivery = createFinalNativeWorkspaceDeliveryV1({
      binding,
      installer,
      records: { delivered: async () => undefined },
    });
    const h3Loaded = await bindingHistory.loadAcceptedRevision({
      acceptedRevisionId: h3Accepted.acceptedRevisionId,
      acceptedRecordId: h3Accepted.acceptedRecordId,
    });
    if (h3Loaded.kind !== "loaded") throw new Error("native H3 material is unavailable");
    expect(binding.pause().phase).toBe("paused");
    failAcknowledgementAdvance = true;
    const heldDelivery = await delivery.deliver(
      h3Accepted,
      h3Loaded,
      new AbortController().signal,
      (work) => deliveryWork.push(work),
    );
    expect(heldDelivery).toMatchObject({
      sourceSynchronization: {
        kind: "held",
        acceptedHead: h3Accepted.head,
        diagnostics: [
          {
            code: "KST_SOURCE_INSTALL_HELD",
            repair: { params: { reason: "post-install-not-acknowledged" } },
          },
        ],
      },
      application: { kind: "none" },
      servedPromotion: { kind: "none" },
    });
    expect(installer.install).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(readFileSync(join(nativeRoot, "app/main.tsx")))).toContain(
      'class="p-4 grid"',
    );
    expect(new TextDecoder().decode(readFileSync(join(nativeRoot, "app/value.tsx")))).toContain(
      "<span>9</span>",
    );
    expect(await acknowledgements.load(durableAcknowledgement.attachmentId)).toEqual(
      durableAcknowledgement,
    );
    expect(deliveryWork.some((work) => (work.installationReceipts ?? 0) > 0)).toBe(true);
    expect(deliveryWork.some((work) => (work.scansStarted ?? 0) > 0)).toBe(true);
    expect(deliveryWork.some((work) => (work.filesRead ?? 0) > 0)).toBe(true);
    expect(deliveryWork.some((work) => (work.mutationsCompleted ?? 0) > 0)).toBe(true);
    expect(deliveryWork.some((work) => (work.bytesWritten ?? 0) > 0)).toBe(true);
    expect(deliveryWork.every((work) => (work.sourceHashesCompleted ?? 0) === 0)).toBe(true);
    expect(deliveryWork.every((work) => (work.sourceTreesCompleted ?? 0) === 0)).toBe(true);
    expect(deliveryWork.every((work) => (work.assetHashesCompleted ?? 0) === 0)).toBe(true);
    expect(deliveryWork.every((work) => (work.assetTreesCompleted ?? 0) === 0)).toBe(true);
    expect(Uint8Array.from(readFileSync(join(nativeRoot, "public/logo.png")))).toEqual(GATE_D_PNG);
    expect(deliveryWork.some((work) => (work.captureFilesRead ?? 0) > 0)).toBe(true);
    expect(deliveryWork.some((work) => (work.acknowledgementAdvancesStarted ?? 0) > 0)).toBe(true);

    failAcknowledgementAdvance = false;
    const synchronizedDelivery = await delivery.deliver(
      h3Accepted,
      h3Loaded,
      new AbortController().signal,
      () => {},
    );
    expect(synchronizedDelivery.sourceSynchronization).toEqual({
      kind: "synchronized",
      acceptedHead: h3Accepted.head,
    });
    expect(binding.status().phase).toBe("paused");
    expect(installer.install).toHaveBeenCalledOnce();
    expect(await acknowledgements.load(durableAcknowledgement.attachmentId)).toMatchObject({
      head: h3Accepted.head,
      workspace: { generation: 2 },
    });
    const settledAcknowledgement = await acknowledgements.load(durableAcknowledgement.attachmentId);
    writeFileSync(
      join(nativeRoot, "app/value.tsx"),
      E.encode("export function Value(){ return <span>12</span>; }\n"),
    );
    const externalWriteWork: Readonly<Record<string, number>>[] = [];
    const externalWrite = await delivery.deliver(
      h3Accepted,
      h3Loaded,
      new AbortController().signal,
      (work) => externalWriteWork.push(work),
    );
    // A newer save is pending, not held: the binding's resume rescans and captures it.
    expect(externalWrite.sourceSynchronization).toEqual({
      kind: "pending",
      acceptedHead: h3Accepted.head,
    });
    expect(installer.install).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(readFileSync(join(nativeRoot, "app/value.tsx")))).toContain(
      "<span>12</span>",
    );
    expect(await acknowledgements.load(durableAcknowledgement.attachmentId)).toEqual(
      settledAcknowledgement,
    );
    expect(externalWriteWork.some((work) => (work.captureAttempts ?? 0) > 0)).toBe(true);
    writeFileSync(
      join(nativeRoot, "app/value.tsx"),
      editedWorkspace.sources.find((source) => source.canonicalPath === "app/value.tsx")!.bytes,
    );
    const h3Material = await bindingHistory.loadAcceptedRevision(h3Accepted);
    if (h3Material.kind !== "loaded" || h3Material.material.deliveryIntent === undefined) {
      throw new Error("native H3 delivery material is unavailable");
    }
    const malformed = await binding.installAccepted({
      material: Object.freeze({ ...h3Material.material.nativeInstallation }) as never,
      installer,
    });
    expect(malformed.status.phase).toBe("paused");
    expect(malformed.verifiedSynchronization).toBe(false);
    expect(malformed.targetWork).toMatchObject({
      acceptedCodecCallsStarted: 0,
      intentCodecCallsStarted: 0,
      sourceOwnershipStarted: 0,
      assetOwnershipStarted: 0,
      sourceTreesStarted: 0,
    });
    expect(malformed.installerWork.mutationsStarted).toBe(0);
    expect(installer.install).toHaveBeenCalledOnce();
    const freshCurrentHost = await host(bindingHistory, ecosystem);
    const freshCurrentSnapshot = freshCurrentHost.acceptedSnapshot();
    if (freshCurrentSnapshot === null) throw new Error("fresh H3 snapshot is unavailable");
    const freshCurrentRecovery = await freshCurrentHost.recovery.recoverAccepted(
      {
        snapshot: freshCurrentSnapshot,
        derivationContext: context(),
        reason: "accepted-facts-missing",
      },
      new AbortController().signal,
    );
    expect(freshCurrentRecovery.outcome.kind).toBe("recovered");
    expect(freshCurrentRecovery.work.preparation[0]?.incrementalOwners).toMatchObject({
      completeSourceRostersScanned: 1,
      completeNfRostersScanned: 1,
      producerCompiles: 2,
      producerEmits: 2,
    });
    const replayRoot = mkdtempSync(join(tmpdir(), "karst-project-authoring-native-replay-"));
    roots.push(replayRoot);
    for (const item of [...editedWorkspace.sources, ...editedWorkspace.assets]) {
      const target = join(replayRoot, "canonicalPath" in item ? item.canonicalPath : item.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, item.bytes);
    }
    let replayGeneration = 0;
    const replayLease = Object.freeze({
      ...nativeLease,
      bindingIncarnation: 3,
      roots: Object.freeze([{ realPath: replayRoot, projectPathPrefix: "" }]),
      token: "project-authoring-host-native-replay",
      nextGeneration: () => ++replayGeneration,
      release: vi.fn(async () => {}),
    });
    const replayAcknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    expect(await replayAcknowledgements.advance(null, durableAcknowledgement)).toEqual({
      kind: "advanced",
    });
    const replayBinding = createNativeWorkspaceBindingV2({
      lease: replayLease,
      snapshotter: createPortableSavedWorkspaceSnapshotterV2({ lease: replayLease }),
      authoring: bindingHost.authoring,
      recovery: bindingHost.recovery,
      async acceptedSnapshot() {
        const accepted = bindingHistory.accepted();
        return accepted === null
          ? null
          : Object.freeze({
              accepted,
              derivationContext: context(),
            });
      },
      acknowledgements: replayAcknowledgements,
      contentBlobs: blobs,
    });
    const replayed = await replayBinding.start();
    expect(replayed).toMatchObject({
      phase: "acknowledgement-required",
      acknowledgement: durableAcknowledgement,
      work: { recovery: [expect.any(Object)], authoring: [expect.any(Object), expect.any(Object)] },
    });
    expect(replayed.diagnostics).toEqual([
      {
        kind: "native-install-required",
        expectedWorkspaceRevision: replayed.workspace,
      },
    ]);
    await replayBinding.detach();
    expect(nativeLease.release).not.toHaveBeenCalled();
    await binding.detach();
    expect(nativeLease.release).toHaveBeenCalledOnce();
  }, 180_000);

  test("retains partial producer work when cold owner production throws or is cancelled", async () => {
    const unpersistedHistory = history();
    const unpersisted = await host(unpersistedHistory, await clientEcosystemBuilderFixture());
    const missingCandidate = await unpersisted.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    expect(missingCandidate.kind).toBe("held");
    expect(unpersistedHistory.accepted()).toBeNull();

    const persisted = await persistedEcosystemBuilder();
    const mismatchedBuilder = Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]) => persisted(options),
      {
        library: persisted.library,
        installedGraphIdentity: persisted.installedGraphIdentity,
        candidateFor: (
          options: Parameters<EcosystemBundleBuilder>[0],
          module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
        ) => {
          const identity = persisted.candidateFor?.(options, module);
          return identity === undefined
            ? undefined
            : Object.freeze({
                ...identity,
                sortedRequestedSpecifiers: Object.freeze([
                  ...identity.sortedRequestedSpecifiers,
                  "unrequested-package",
                ]),
              });
        },
      },
    );
    const mismatchedHistory = history();
    const mismatched = await host(mismatchedHistory, mismatchedBuilder);
    const extraCandidate = await mismatched.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    expect(extraCandidate.kind).toBe("held");
    expect(mismatchedHistory.accepted()).toBeNull();

    const throwingHistory = history();
    const throwing = await host(
      throwingHistory,
      undefined,
      Object.freeze({
        publish: async () => {
          throw new Error("injected client publisher failure");
        },
      }),
    );
    const refused = await throwing.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    expect(refused.kind).toBe("held");
    expect(refused.work.preparation[0]?.incrementalOwners).toMatchObject({
      completeSourceRostersScanned: 1,
      completeNfRostersScanned: 1,
      producerCompiles: 2,
      producerEmits: 0,
    });
    expect(throwingHistory.accepted()).toBeNull();

    const cancelledHistory = history();
    const controller = new AbortController();
    const cancelledHost = await host(
      cancelledHistory,
      undefined,
      Object.freeze({
        publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) => {
          controller.abort();
          return Object.freeze({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
            ),
          });
        },
      }),
    );
    const cancelled = await cancelledHost.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: projectSource(1),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      controller.signal,
    );
    expect(cancelled.kind).toBe("cancelled");
    expect(cancelled.work.preparation[0]?.incrementalOwners).toMatchObject({
      completeSourceRostersScanned: 1,
      completeNfRostersScanned: 1,
      producerCompiles: 2,
      producerEmits: 1,
    });
    expect(cancelledHistory.accepted()).toBeNull();
  }, 180_000);

  test("publishes persisted installed-ecosystem material and globally rebuilds its removal", async () => {
    const acceptedHistory = history();
    const current = await host(acceptedHistory, await persistedEcosystemBuilder());
    const opening = await current.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: ecosystemProjectSource(true),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      }),
      new AbortController().signal,
    );
    if (opening.kind !== "ready")
      throw new Error(
        JSON.stringify({
          kind: opening.kind,
          diagnostics: "diagnostics" in opening ? opening.diagnostics : [],
        }),
      );
    const committed = await current.authoring.commit(
      opening.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(`ecosystem commit is ${committed.kind}`);
    const identity = committed.accepted.ecosystem;
    expect(identity?.sortedRequestedSpecifiers).toEqual([
      "@kobalte/core/button",
      "@solidjs/router",
    ]);
    const loaded = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    });
    if (loaded.kind !== "loaded" || identity === undefined) {
      throw new Error("accepted ecosystem material is unavailable");
    }
    const artifactIds = loaded.material.sidecars
      .filter((sidecar) => sidecar.kind === "artifact")
      .map((sidecar) => sidecar.id);
    expect(artifactIds).toEqual(
      expect.arrayContaining([
        identity.ecosystemCandidateDigest,
        identity.baseClientLibraryHash,
        identity.ecosystemModuleHash,
      ]),
    );
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted ecosystem snapshot required");
    const successor = await current.authoring.assess(
      await successorRequest(acceptedHistory, snapshot, 2),
      new AbortController().signal,
    );
    if (successor.kind !== "ready")
      throw new Error(
        JSON.stringify({
          kind: successor.kind,
          diagnostics: "diagnostics" in successor ? successor.diagnostics : [],
        }),
      );
    expect(successor.work.preparation[0]?.incrementalOwners).toMatchObject({
      completeSourceRostersScanned: 1,
      completeNfRostersScanned: 1,
      producerCompiles: 2,
      producerEmits: 2,
    });
    const removed = await current.authoring.commit(
      successor.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    expect(removed.kind).toBe("accepted");
    if (removed.kind !== "accepted") return;
    expect(removed.accepted.ecosystem?.sortedRequestedSpecifiers).toEqual(["@solidjs/router"]);
    const successorLoaded = await acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: removed.accepted.acceptedRevisionId,
      acceptedRecordId: removed.accepted.acceptedRecordId,
    });
    if (successorLoaded.kind !== "loaded" || removed.accepted.ecosystem === undefined) {
      throw new Error("accepted successor ecosystem material is unavailable");
    }
    const successorArtifacts = new Map(
      successorLoaded.material.sidecars
        .filter((sidecar) => sidecar.kind === "artifact")
        .map((sidecar) => [sidecar.id, sidecar.bytes]),
    );
    expect(successorArtifacts.has(removed.accepted.ecosystem.ecosystemCandidateDigest)).toBe(true);
    expect(successorArtifacts.has(removed.accepted.ecosystem.ecosystemModuleHash)).toBe(true);
    expect(
      [...successorArtifacts.values()].some((bytes) =>
        new TextDecoder().decode(bytes).includes(removed.accepted.ecosystem!.ecosystemModuleUrl),
      ),
    ).toBe(true);
  }, 180_000);

  test("rotates bundle membership for a newly imported installed package on the live checker and context", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "karst-project-authoring-installed-selection-"));
    roots.push(projectRoot);
    await installTestReleasePackages(projectRoot);
    const installed = await installTestDependencies(projectRoot);
    const authorities = await createProjectSessionAuthorities(
      projectRoot,
      TEST_INSTALLED_RUNTIME_AUTHORITY,
      TEST_SERVING_PROJECTION,
      undefined,
      undefined,
      installed,
    );
    const selection = createInstalledCheckerSelectionOwnerV1(
      authorities.projectDependencies,
      TEST_SERVING_PROJECTION,
      { checker: "tsrs" },
    );
    const startedBackends: InstalledCheckerVerdictBackendV1[] = [];
    let maximumConcurrentBackends = 0;
    const observedBackendSelector: ProjectInstalledCheckerBackendSelectorV1 = Object.freeze({
      async select(...args: Parameters<ProjectInstalledCheckerBackendSelectorV1["select"]>) {
        const selected = await selection.backendSelector.select(...args);
        return Object.freeze({
          ...selected,
          factory: Object.freeze({
            ...selected.factory,
            async create() {
              const attempt = await selected.factory.create();
              if (attempt.kind === "ready") {
                startedBackends.push(attempt.backend);
                maximumConcurrentBackends = Math.max(
                  maximumConcurrentBackends,
                  startedBackends.filter((backend) => !backend.closed).length,
                );
              }
              return attempt;
            },
          }),
        });
      },
    });
    try {
      const baseline = selection.select(
        projectBaseDerivationContextV1(
          authorities,
          "nf",
          undefined,
          Object.freeze({
            defaultExecutor: uniformHostExecutorsV1("esm"),
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          }),
        ),
      );
      const ecosystemBuilder = authorities.clientEcosystemBuilderFor();
      const acceptedHistory = history();
      const current = await host(
        acceptedHistory,
        ecosystemBuilder,
        undefined,
        observedBackendSelector,
        undefined,
        createProjectAdmissionPolicyV1({ confirmations: true }),
      );
      const openingSource = styledEcosystemProjectSource(false, 1);
      const opening = await current.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: openingSource,
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: baseline.context,
        }),
        new AbortController().signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      expect(opening.candidate.prepared.ecosystem?.sortedRequestedSpecifiers).toEqual([
        "@solidjs/router",
      ]);
      expect(opening.candidate.prepared.derivationContextId).toBe(baseline.context.id);
      const opened = await current.authoring.commit(
        opening.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      const openingSnapshot = current.acceptedSnapshot();
      if (openingSnapshot === null) throw new Error("installed opening snapshot is unavailable");

      const addedSource = styledEcosystemProjectSource(true, 2);
      const priorValue = openingSource.files.find((file) => file.path === "app/value.tsx")!;
      const addedValue = addedSource.files.find((file) => file.path === "app/value.tsx")!;
      const priorStyle = openingSource.files.find((file) => file.path === "app/styles.css")!;
      const addedStyle = addedSource.files.find((file) => file.path === "app/styles.css")!;
      const added = await current.authoring.assess(
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis: openingSnapshot,
            changes: Object.freeze([
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: priorValue.path,
                expectedContentHash: await sourceContentHash(priorValue.bytes),
                source: addedValue.bytes,
              }),
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: priorStyle.path,
                expectedContentHash: await sourceContentHash(priorStyle.bytes),
                source: addedStyle.bytes,
              }),
            ] as const),
          }),
          derivationContext: baseline.context,
        }),
        new AbortController().signal,
      );
      if (added.kind !== "ready") throw new Error(JSON.stringify(added));
      const addedEvidence = added.candidate.prepared.ecosystem;
      if (addedEvidence === undefined) throw new Error("added ecosystem evidence is unavailable");
      expect(addedEvidence.sortedRequestedSpecifiers).toEqual([
        "@kobalte/core/button",
        "@solidjs/router",
      ]);
      expect(addedEvidence.installedGraphIdentity).toBe(
        ecosystemGraphIdentity(authorities.projectDependencies.identity, [
          "@kobalte/core/button",
          "@solidjs/router",
        ]),
      );
      // The roster is not part of the context: one warm preparation on the live checker.
      expect(added.candidate.prepared.derivationContextId).toBe(baseline.context.id);
      expect(added.candidate.gate.assessment.preparedId).toBe(added.candidate.prepared.preparedId);
      expect(added.work.preparation).toHaveLength(1);
      expect(added.work.preparation[0]).toMatchObject({
        mode: "warm",
        installedChecker: { acquisitions: [], startups: [], checks: [expect.any(Object)] },
      });
      const acceptedAdded = await current.authoring.commit(
        added.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (acceptedAdded.kind !== "accepted") throw new Error(JSON.stringify(acceptedAdded));
      expect(acceptedAdded.accepted.ecosystem).toEqual(addedEvidence);
      expect(acceptedAdded.accepted.derivationAuthority.derivationContextId).toBe(
        baseline.context.id,
      );
      const addedMaterial = await acceptedHistory.loadAcceptedRevision({
        acceptedRevisionId: acceptedAdded.accepted.acceptedRevisionId,
        acceptedRecordId: acceptedAdded.accepted.acceptedRecordId,
      });
      if (addedMaterial.kind !== "loaded") throw new Error(JSON.stringify(addedMaterial));
      expect(
        addedMaterial.material.sidecars.some(
          (row) => row.kind === "artifact" && row.id === addedEvidence.ecosystemModuleHash,
        ),
      ).toBe(true);

      const addedSnapshot = current.acceptedSnapshot();
      if (addedSnapshot === null) throw new Error("installed successor snapshot is unavailable");
      const removedSource = styledEcosystemProjectSource(false, 3);
      const removedValue = removedSource.files.find((file) => file.path === "app/value.tsx")!;
      const removedStyle = removedSource.files.find((file) => file.path === "app/styles.css")!;
      const removed = await current.authoring.assess(
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis: addedSnapshot,
            changes: Object.freeze([
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: addedValue.path,
                expectedContentHash: await sourceContentHash(addedValue.bytes),
                source: removedValue.bytes,
              }),
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: addedStyle.path,
                expectedContentHash: await sourceContentHash(addedStyle.bytes),
                source: removedStyle.bytes,
              }),
            ] as const),
          }),
          derivationContext: baseline.context,
        }),
        new AbortController().signal,
      );
      if (removed.kind !== "ready" && removed.kind !== "confirmation-required") {
        throw new Error(JSON.stringify(removed));
      }
      const removedEvidence = removed.candidate.prepared.ecosystem;
      if (removedEvidence === undefined)
        throw new Error("removed ecosystem evidence is unavailable");
      expect(removedEvidence.sortedRequestedSpecifiers).toEqual(["@solidjs/router"]);
      expect(removedEvidence.installedGraphIdentity).toBe(
        opening.candidate.prepared.ecosystem?.installedGraphIdentity,
      );
      expect(removed.candidate.prepared.derivationContextId).toBe(baseline.context.id);
      expect(removed.work.preparation).toHaveLength(1);
      expect(removed.work.preparation[0]).toMatchObject({
        mode: "warm",
        installedChecker: { acquisitions: [], startups: [], checks: [expect.any(Object)] },
      });
      const removalConfirmation =
        removed.kind === "confirmation-required"
          ? Object.freeze({
              assessmentId: removed.candidate.gate.assessment.assessmentId,
              confirmationId: "installed-membership-removal-confirmed",
            })
          : undefined;
      const acceptedRemoved = await current.authoring.commit(
        removed.candidate,
        removalConfirmation,
        new AbortController().signal,
        "agent",
      );
      if (acceptedRemoved.kind !== "accepted") throw new Error(JSON.stringify(acceptedRemoved));
      expect(acceptedRemoved.accepted.ecosystem?.sortedRequestedSpecifiers).toEqual([
        "@solidjs/router",
      ]);
      expect(acceptedRemoved.accepted.derivationAuthority.derivationContextId).toBe(
        baseline.context.id,
      );
      expect(startedBackends).toHaveLength(1);
      expect(maximumConcurrentBackends).toBe(1);
    } finally {
      await selection.close();
      await authorities.close?.();
    }
  }, 180_000);
});

describe("draft reads", () => {
  test("reads a draft's NF from the accepted facts and leaves the accepted revision current", async () => {
    const signal = new AbortController().signal;
    const acceptedHistory = history();
    const current = await host(acceptedHistory);
    const assessed = await current.authoring.assess(
      {
        kind: "project-opening",
        source: projectSource(1),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      signal,
    );
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const opened = await current.authoring.commit(assessed.candidate, undefined, signal, "agent");
    if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
    const snapshot = current.acceptedSnapshot()!;
    const retained = await current.acceptedNormProject(snapshot);
    if (retained.kind !== "available") throw new Error(`retained inspection is ${retained.kind}`);
    const draftRead = await successorRequest(acceptedHistory, snapshot, 41);
    const faults = vi.fn();
    const draft = await current.draftNormProject(draftRead.change, context(), faults);
    if (draft === null) throw new Error("a draft read prepares from the accepted facts");
    expect(faults).not.toHaveBeenCalled();
    expect(draft.files.map((file) => file.path)).toEqual(["app/main.tsx", "app/value.tsx"]);
    expect(draft.files[1]!.nf).not.toEqual(retained.project.files[1]!.nf);
    expect(draft.files[0]!.nf).toEqual(retained.project.files[0]!.nf);
    expect(current.acceptedSnapshot()).toEqual(snapshot);
    expect(await current.inspection(snapshot)).toEqual({ kind: "available" });

    const sourceFiles = (value: number) =>
      projectSource(value).files.map((file) => ({
        path: file.path,
        source: new TextDecoder().decode(file.bytes),
      }));
    const emit = vi.fn<ProjectActivityEmit>();
    const read = (files: ReturnType<typeof sourceFiles>) =>
      readProjectDraftNormV1(
        { host: current, derivationContext: () => context(), emit },
        snapshot,
        sourceFiles(1),
        files,
      );
    // A draft that does not parse is the draft's own refusal, not a fault.
    await expect(
      read([sourceFiles(1)[0]!, { path: "app/value.tsx", source: "export function helper(: {" }]),
    ).resolves.toBeNull();
    expect(emit).not.toHaveBeenCalled();
    // A failing port makes preparation's catch answer a system fault on a valid draft.
    const acceptedRead = vi.spyOn(acceptedHistory, "accepted").mockImplementation(() => {
      throw new Error("accepted read failed");
    });
    await expect(read(sourceFiles(41))).resolves.toBeNull();
    acceptedRead.mockRestore();
    expect(emit.mock.calls).toEqual([
      [
        {
          kind: "note",
          component: "draft-read",
          level: "error",
          message: expect.stringContaining("KST_INTERNAL_FAULT"),
          detail: [
            expect.objectContaining({
              code: "KST_INTERNAL_FAULT",
              fault: "system",
              message: expect.stringContaining("accepted read failed"),
            }),
          ],
        },
      ],
    ]);
  }, 120_000);

  test("a startup upgrade under a new context admits, and the following edit commits", async () => {
    const signal = new AbortController().signal;
    const acceptedHistory = history();
    const current = await host(acceptedHistory);
    const committed = async (request: Parameters<typeof current.authoring.assess>[0]) => {
      const assessed = await current.authoring.assess(request, signal);
      if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
      const accepted = await current.authoring.commit(
        assessed.candidate,
        undefined,
        signal,
        "agent",
      );
      if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
      return accepted.accepted;
    };
    const opened = await committed({
      kind: "project-opening",
      source: projectSource(1),
      assets: { revision: 1, assets: [] },
      derivationContext: context(),
    });
    const { id: _id, ...base } = context();
    const requested = resolvedDerivationContextV1({
      ...base,
      preparationAlgorithm: derivationAuthorityV1({
        revision: 1,
        kind: "preparation-algorithm",
        components: [
          Object.freeze({
            revision: 1 as const,
            name: "preparation-algorithm-project-authoring-host",
            version: "v9",
            bytes: E.encode("preparation-algorithm:9"),
          }),
        ],
      }),
    });
    expect(requested.id).not.toBe(opened.derivationAuthority.derivationContextId);
    // The configuration is unchanged, so only established installed-authority drift upgrades.
    const upgraded = await admitProjectStartupConfigurationV1({
      history: acceptedHistory,
      host: current,
      configuration: requested.admissionConfiguration,
      installedAuthorityChanged: true,
      context: async () => requested,
      signal,
    });
    expect(upgraded.head.seq).toBe(opened.head.seq + 1);
    expect(upgraded.derivationAuthority.derivationContextId).toBe(requested.id);

    const recovered = await current.recovery.recoverAccepted(
      {
        snapshot: current.acceptedSnapshot()!,
        derivationContext: requested,
        reason: "accepted-facts-missing",
      },
      signal,
    );
    expect(recovered.outcome.kind, JSON.stringify(recovered.outcome)).toBe("recovered");
    const edited = await committed({
      ...(await successorRequest(acceptedHistory, current.acceptedSnapshot()!, 2)),
      derivationContext: requested,
    });
    expect(edited.head.seq).toBe(upgraded.head.seq + 1);
  }, 120_000);
});

describe("restart analysis snapshot", () => {
  const signal = new AbortController().signal;
  type Host = Awaited<ReturnType<typeof host>>;
  const committed = async (current: Host, request: Parameters<Host["authoring"]["assess"]>[0]) => {
    const assessed = await current.authoring.assess(request, signal);
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const accepted = await current.authoring.commit(assessed.candidate, undefined, signal, "agent");
    if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
    return accepted;
  };
  const opening = () =>
    Object.freeze({
      kind: "project-opening" as const,
      source: projectSource(1),
      assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
      derivationContext: context(),
    });
  const successorOf = async (
    acceptedHistory: NativeAcceptedProjectHistory,
    current: Host,
    value: number,
    derivationContext: ResolvedDerivationContextV1 = context(),
  ) => {
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("accepted snapshot unavailable");
    return committed(
      current,
      Object.freeze({
        ...(await successorRequest(acceptedHistory, snapshot, value)),
        derivationContext,
      }),
    );
  };
  /** `context()` with SSR on. */
  const ssrContext = (): ResolvedDerivationContextV1 => {
    const { id: _id, ...on } = context();
    return resolvedDerivationContextV1({
      ...on,
      admissionConfiguration: { ...on.admissionConfiguration, ssr: true },
    });
  };
  /** An opening and one successor with the flushed snapshot, in a closed history. */
  const acceptedWithSnapshot = async () => {
    const acceptedHistory = history();
    const first = await host(acceptedHistory);
    await committed(first, opening());
    const successor = await successorOf(acceptedHistory, first, 2);
    const flushes: unknown[] = [];
    const observe = (event: unknown) => {
      if ((event as { kind?: unknown }).kind === "analysis-snapshot-flush") flushes.push(event);
    };
    subscribe("karst.installed.measurement.v1", observe);
    try {
      await first.flushAnalysisSnapshot();
    } finally {
      unsubscribe("karst.installed.measurement.v1", observe);
    }
    expect(flushes).toEqual([
      expect.objectContaining({ trigger: "requested", outcome: "written" }),
    ]);
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    await acceptedHistory.close();
    return { root: historyRoots.get(acceptedHistory)!, snapshot: loaded.snapshot };
  };
  const restart = async (
    root: string,
    options: {
      readonly withoutSnapshot?: boolean;
      readonly derivationContext?: ResolvedDerivationContextV1;
      /** Return a recovery that did not recover instead of throwing. */
      readonly anyOutcome?: boolean;
      readonly clientEcosystemBuilder?: EcosystemBundleBuilder;
      readonly checkerBackendFactory?: ProjectInstalledCheckerBackendFactoryV1;
    } = {},
  ) => {
    const reopened = openFileAcceptedProjectHistory(root).history;
    expect((await reopened.recover()).kind).toBe("recovered");
    if (options.withoutSnapshot === true) {
      const load = reopened.loadAnalysisSnapshot.bind(reopened);
      vi.spyOn(reopened, "loadAnalysisSnapshot").mockImplementation(async (selector) =>
        Object.freeze({ kind: "missing", work: (await load(selector)).work }),
      );
    }
    const current = await host(
      reopened,
      options.clientEcosystemBuilder,
      undefined,
      options.checkerBackendFactory,
    );
    const snapshot = current.acceptedSnapshot();
    if (snapshot === null) throw new Error("restarted snapshot unavailable");
    let compileJobs = 0;
    let chunkScanJobs = 0;
    let checkJobs = 0;
    /** The code of each chunk scan and merged-module check job. */
    const scanCodes: string[] = [];
    /** Client transform jobs whose reply failed. */
    let failedJobs = 0;
    // A restart is a fresh process: no in-process scan, transform, check or closure analysis
    // result, and no unit's environment names, survives it.
    resetChunkScanCachesForTests();
    seedUnitEnvironmentReadNamesV1([]);
    resetClosureAnalysisMemoV1();
    resetUiProjectionChecksForTests();
    const callableProducer = vi.spyOn(effects, "analyzeProjectCallables");
    let serverCallableAnalyses = 0;
    const port = clientTransformPort();
    const restorePort = installClientTransformPort({
      run(op, input) {
        if (op === "compileDeclaration") compileJobs += 1;
        if (op.startsWith("chunk")) chunkScanJobs += 1;
        if (op === "checkMergedModule") checkJobs += 1;
        if (op.startsWith("chunk") || op === "checkMergedModule")
          scanCodes.push((input as { code: string }).code);
        const reply = port.run(op, input);
        reply.catch(() => (failedJobs += 1));
        return reply;
      },
    });
    let recovery: Awaited<ReturnType<Host["recovery"]["recoverAccepted"]>>;
    const counts = new Map<string, number>();
    const work = globalThis as { __karstWorkSinkV1?: unknown };
    work.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      // A span counts its calls.
      span: (name: string) => counts.set(`${name}.calls`, (counts.get(`${name}.calls`) ?? 0) + 1),
      mark: () => undefined,
    };
    RECOVERY_PARSING.active = true;
    RECOVERY_PARSING.facts.length = RECOVERY_PARSING.oracle.length = 0;
    PREPROCESSED_SOURCES.length = 0;
    try {
      recovery = await current.recovery.recoverAccepted(
        {
          snapshot,
          derivationContext: options.derivationContext ?? context(),
          reason: "accepted-facts-missing",
        },
        signal,
      );
    } finally {
      delete work.__karstWorkSinkV1;
      RECOVERY_PARSING.active = false;
      restorePort();
      serverCallableAnalyses = callableProducer.mock.calls.length;
      callableProducer.mockRestore();
    }
    if (recovery.outcome.kind !== "recovered" && options.anyOutcome !== true)
      throw new Error(JSON.stringify(recovery.outcome));
    return {
      outcome: recovery.outcome,
      history: reopened,
      host: current,
      compileJobs,
      chunkScanJobs,
      checkJobs,
      scanCodes,
      failedJobs,
      serverCallableAnalyses,
      /** Every work count recovery made. */
      work: counts as ReadonlyMap<string, number>,
      /** Recovery's server module emissions: emitted cold and restored from the snapshot. */
      serverEmissions: Object.freeze({
        cold: counts.get("service.server-emission.modules.cold") ?? 0,
        restored: counts.get("service.server-emission.modules.restored") ?? 0,
      }),
      actualParsedPaths: [...RECOVERY_PARSING.facts],
      oracleParsedPaths: [...RECOVERY_PARSING.oracle],
      actualPreprocessedSources: [...PREPROCESSED_SOURCES],
      rejected: recovery.work.preparation.reduce(
        (sum, row) => sum + row.analysisSnapshotsRejected,
        0,
      ),
      snapshotReads: recovery.work.history.reduce(
        (sum, row) => sum + row.work.analysisPagesRead,
        0,
      ),
      parsedSourceUnits: recovery.work.preparation.reduce(
        (sum, row) => sum + row.parsedSourceUnits,
        0,
      ),
    };
  };
  /**
   * `run`'s value, the work counts it made (a span counting its calls as `<name>.calls`) and the
   * code of each chunk scan and merged-module check job it issued.
   */
  const countsDuring = async <T>(run: () => Promise<T>) => {
    const counts = new Map<string, number>();
    const scanCodes: string[] = [];
    const jobs = new Map<string, number>();
    const work = globalThis as { __karstWorkSinkV1?: unknown };
    work.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: (name: string) => counts.set(`${name}.calls`, (counts.get(`${name}.calls`) ?? 0) + 1),
      mark: () => undefined,
    };
    const port = clientTransformPort();
    const restorePort = installClientTransformPort({
      run(op, input) {
        jobs.set(op, (jobs.get(op) ?? 0) + 1);
        if (op.startsWith("chunk") || op === "checkMergedModule")
          scanCodes.push((input as { code: string }).code);
        return port.run(op, input);
      },
    });
    try {
      const value = await run();
      return {
        value,
        work: counts as ReadonlyMap<string, number>,
        scanCodes,
        /** Client transform jobs by op. */
        jobs: jobs as ReadonlyMap<string, number>,
      };
    } finally {
      restorePort();
      delete work.__karstWorkSinkV1;
    }
  };
  /** The work of server artifact pieces, route metadata and UI owner pieces, by outcome. */
  const serverPartWork = (work: ReadonlyMap<string, number>) => ({
    routeMetadataCold: work.get("service.server-route-metadata.modules.cold") ?? 0,
    routeMetadataRestored: work.get("service.server-route-metadata.modules.restored") ?? 0,
    serverPiecesCold: work.get("service.server-artifact-pieces.modules.cold") ?? 0,
    serverPiecesRestored: work.get("service.server-artifact-pieces.modules.restored") ?? 0,
    ownerPiecesResealed: work.get("service.ui-seal.owner-pieces.resealed") ?? 0,
    ownerPiecesRestored: work.get("service.ui-seal.owner-pieces.restored") ?? 0,
  });
  const copyOf = (root: string): string => {
    const copy = mkdtempSync(join(tmpdir(), "karst-analysis-snapshot-"));
    roots.push(copy);
    cpSync(root, copy, { recursive: true });
    return copy;
  };
  const rewrite = async (
    root: string,
    snapshot: Parameters<NativeAcceptedProjectHistory["writeAnalysisSnapshot"]>[0],
  ) => {
    const writer = openFileAcceptedProjectHistory(root).history;
    expect((await writer.recover()).kind).toBe("recovered");
    expect(await writer.writeAnalysisSnapshot(snapshot)).toBe("written");
    await writer.close();
  };

  /**
   * One opening plus successor with its flushed snapshot, built once: every case restarts a copy.
   * The cold baseline (no snapshot) and its successor are the same for every copy, so the cases
   * that only compare a rejected restore against cold reuse one baseline.
   */
  const suiteRoots: string[] = [];
  let base: Awaited<ReturnType<typeof acceptedWithSnapshot>>;
  let coldBaseline: Readonly<{
    compileJobs: number;
    chunkScanJobs: number;
    parsedSourceUnits: number;
    successor: Awaited<ReturnType<typeof successorOf>>["accepted"];
  }>;
  const baseCopy = () => copyOf(base.root);
  beforeAll(async () => {
    const built = await acceptedWithSnapshot();
    const root = mkdtempSync(join(tmpdir(), "karst-analysis-snapshot-base-"));
    suiteRoots.push(root);
    cpSync(built.root, root, { recursive: true });
    base = { root, snapshot: built.snapshot };
    const cold = await restart(copyOf(root), { withoutSnapshot: true });
    try {
      coldBaseline = Object.freeze({
        compileJobs: cold.compileJobs,
        chunkScanJobs: cold.chunkScanJobs,
        parsedSourceUnits: cold.parsedSourceUnits,
        successor: (await successorOf(cold.history, cold.host, 3)).accepted,
      });
    } finally {
      await cold.history.close();
    }
  }, 600_000);
  afterAll(() => {
    for (const root of suiteRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  test("restores the accepted analysis as a cold restart derives it, across later edits", async () => {
    const { snapshot } = base;
    const root = baseCopy();
    expect(snapshot.clientCompileUnits.length).toBeGreaterThan(0);
    const coldRoot = copyOf(root);
    const restored = await restart(root);
    const cold = await restart(coldRoot, { withoutSnapshot: true });
    expect(restored.rejected).toBe(0);
    expect(cold.rejected).toBe(0);
    // Cold restart reads the root and each distinct retained entry once, including the
    // module/owner analysis pages. Later edits use the restored objects without reading pages.
    // A closure analysis part is read at the first lookup of one of its owners, not at the start.
    expect(snapshot.normalization?.units.length).toBeGreaterThan(0);
    const closureParts = snapshot.normalization!.analysis.closureParts.length;
    expect(closureParts).toBeGreaterThan(0);
    expect(restored.snapshotReads).toBe(
      1 + encodeProjectAnalysisSnapshotV2(snapshot).entries.length - closureParts,
    );
    expect(restored.parsedSourceUnits).toBe(0);
    // Schema emission no longer calls createSourceFile directly; authored units remain restored.
    expect(restored.actualParsedPaths).toEqual([]);
    // Recovery opens no checker, so no component witness parses.
    expect(restored.oracleParsedPaths).toEqual([]);
    expect(restored.actualPreprocessedSources).toEqual([]);
    expect(cold.parsedSourceUnits).toBeGreaterThan(restored.parsedSourceUnits);
    expect(restored.compileJobs).toBe(0);
    // Compiler owners and the link's chunk scans restore; the link reproduces the accepted
    // publication's client module, which promotes the scans.
    expect(restored.chunkScanJobs).toBe(0);
    expect(
      snapshot.clientCompileUnits
        .flatMap((bytes) => JSON.parse(new TextDecoder().decode(bytes)))
        .some((row: unknown[]) => row[0] === "scan-v1"),
    ).toBe(true);
    expect(restored.serverCallableAnalyses).toBe(0);
    expect(cold.serverCallableAnalyses).toBeGreaterThan(0);
    expect(cold.compileJobs).toBeGreaterThan(0);
    expect(cold.chunkScanJobs).toBeGreaterThan(0);
    const warmSnapshotLoads = vi.spyOn(restored.history, "loadAnalysisSnapshot");
    for (const value of [3, 4, 1]) {
      const fromRestored = await successorOf(restored.history, restored.host, value);
      const fromCold = await successorOf(cold.history, cold.host, value);
      expect(fromRestored.accepted).toEqual(fromCold.accepted);
      await restored.host.flushAnalysisSnapshot();
    }
    expect(warmSnapshotLoads).not.toHaveBeenCalled();
    warmSnapshotLoads.mockRestore();
    await restored.history.close();
    await cold.history.close();
  }, 300_000);

  // Interpreted units are prepared again at restart with the same ids; the names stored by unit id
  // are seeded before the first publication, so the first save walks only the unit it changed,
  // where a restart without a snapshot walks every unit. (This builder publishes server records.)
  test("the first save after a restart reads the stored unit environment names", async () => {
    const value = (at: number) =>
      E.encode(
        '"use server";\n"use interpreter";\n' +
          `export function value(): string { return String(process.env.SECRET_VALUE ?? ${at}); }\n`,
      );
    const other = E.encode(
      '"use server";\n"use interpreter";\n' +
        'export function other(): string { return String(import.meta.env.PUBLIC_OTHER ?? ""); }\n',
    );
    const save = async (current: Host, at: number) =>
      committed(
        current,
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis: current.acceptedSnapshot()!,
            changes: Object.freeze([
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: "app/secret.ts",
                expectedContentHash: await sourceContentHash(value(at - 1)),
                source: value(at),
              }),
            ] as const),
          }),
          derivationContext: context(),
        }),
      );
    const acceptedHistory = history();
    const first = await host(acceptedHistory);
    const base = projectSource(1);
    await committed(
      first,
      Object.freeze({
        ...opening(),
        source: Object.freeze({
          ...base,
          files: Object.freeze([
            ...base.files,
            Object.freeze({ path: "app/other.ts", kind: "module" as const, bytes: other }),
            Object.freeze({ path: "app/secret.ts", kind: "module" as const, bytes: value(1) }),
          ]),
        }),
      }),
    );
    await save(first, 2);
    await first.flushAnalysisSnapshot();
    await acceptedHistory.close();
    const root = historyRoots.get(acceptedHistory)!;
    const walked = (work: ReadonlyMap<string, number>) =>
      work.get("nf.environment-read-names.units-walked") ?? 0;
    const firstSave = async (withoutSnapshot: boolean) => {
      const started = await restart(copyOf(root), { withoutSnapshot });
      const names = vi.spyOn(nfTransform, "unitEnvironmentReadNamesV1");
      try {
        const saved = await countsDuring(() => save(started.host, 3));
        return {
          walked: walked(started.work) + walked(saved.work),
          names: names.mock.results.map((result) => result.value as readonly string[]),
          accepted: saved.value.accepted,
        };
      } finally {
        names.mockRestore();
        await started.history.close();
      }
    };
    const restored = await firstSave(false);
    const cold = await firstSave(true);
    expect(restored.accepted).toEqual(cold.accepted);
    // The publication's unit environment names, the unchanged unit's from the stored rows.
    expect(restored.names).toEqual(cold.names);
    expect(restored.names.at(-1)).toEqual(["PUBLIC_OTHER", "SECRET_VALUE"]);
    // The save changed only `app/secret.ts`, one server unit.
    expect(restored.walked).toBeLessThanOrEqual(1);
    expect(cold.walked).toBeGreaterThan(restored.walked);
  }, 300_000);

  test("restored native references match cold successors after import, declaration and removal changes", async () => {
    const root = baseCopy();
    const restored = await restart(root);
    const cold = await restart(copyOf(root), { withoutSnapshot: true });
    const commitChanges = async (
      current: typeof restored,
      replacements: Record<string, string | null>,
    ) => {
      const accepted = current.history.accepted()!;
      const loaded = await current.history.loadAcceptedRevision(accepted);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const changes = await Promise.all(
        Object.entries(replacements).map(async ([path, source]) => {
          const prior = loaded.material.source.files.find((file) => file.path === path)!;
          const expectedContentHash = await sourceContentHash(prior.bytes);
          return source === null
            ? Object.freeze({ operation: "remove-source-unit" as const, path, expectedContentHash })
            : Object.freeze({
                operation: "replace-source-unit" as const,
                path,
                expectedContentHash,
                source: E.encode(source),
              });
        }),
      );
      const assessed = await current.host.authoring.assess(
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis: current.host.acceptedSnapshot()!,
            changes: Object.freeze([changes[0]!, ...changes.slice(1)] as const),
          }),
          derivationContext: context(),
        }),
        signal,
      );
      if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required")
        throw new Error(JSON.stringify(assessed));
      const confirmation =
        assessed.kind === "confirmation-required"
          ? Object.freeze({
              assessmentId: assessed.candidate.gate.assessment.assessmentId,
              confirmationId: "native-restore-successor-confirmed",
            })
          : undefined;
      const result = await current.host.authoring.commit(
        assessed.candidate,
        confirmation,
        signal,
        "agent",
      );
      if (result.kind !== "accepted") throw new Error(JSON.stringify(result));
      return result;
    };
    const successors: readonly Record<string, string | null>[] = [
      {
        "app/main.tsx":
          'import { Value as Item } from "./value"; export default function App(){ return <main><Item/></main>; }',
      },
      {
        "app/value.tsx":
          "export function helper(){ return 31; } export function Value(){ return <span>changed</span>; }",
      },
      {
        "app/main.tsx": "export default function App(){ return <main>removed</main>; }",
        "app/value.tsx": null,
      },
    ];
    for (const replacements of successors) {
      const fromRestored = await commitChanges(restored, replacements);
      const fromCold = await commitChanges(cold, replacements);
      expect(fromRestored.accepted).toEqual(fromCold.accepted);
    }
    await restored.history.close();
    await cold.history.close();
  }, 300_000);

  test("rebuilds cold once for changed entry bytes or an old snapshot epoch", async () => {
    const cases = [
      (database: DatabaseSync) =>
        database
          .prepare(
            "UPDATE canonical_objects SET bytes = ? WHERE namespace = 'project-analysis-entry'",
          )
          .run(E.encode("{}")),
      (database: DatabaseSync) =>
        database
          .prepare("UPDATE analysis_snapshots SET analysis_codec_epoch = ?")
          .run("project-analysis/11"),
    ];
    for (const change of cases) {
      const caseRoot = baseCopy();
      const database = new DatabaseSync(join(caseRoot, "history.sqlite"));
      try {
        change(database);
      } finally {
        database.close();
      }
      const restored = await restart(caseRoot);
      expect(restored.rejected).toBe(1);
      expect(restored.compileJobs).toBe(coldBaseline.compileJobs);
      expect(restored.chunkScanJobs).toBe(coldBaseline.chunkScanJobs);
      expect(restored.parsedSourceUnits).toBe(coldBaseline.parsedSourceUnits);
      expect((await successorOf(restored.history, restored.host, 3)).accepted).toEqual(
        coldBaseline.successor,
      );
      await restored.history.close();
    }
  }, 300_000);

  test("rejects changed compiler owner output once and retries every snapshot family cold", async () => {
    const { snapshot } = base;
    const [first, ...rest] = snapshot.clientCompileUnits;
    const rows = JSON.parse(new TextDecoder().decode(first)) as [string, unknown[]][];
    const output = rows[0]![1];
    const code = output.indexOf("code");
    expect(code % 2).toBe(1);
    output[code + 1] = `${String(output[code + 1])}\n// restore-poison`;
    const clientCompileUnits = [E.encode(JSON.stringify(rows)), ...rest];
    const cases = [
      snapshot.normalization,
      undefined, // Compiler-only restoration still triggers the outer cold retry.
      {
        ...snapshot.normalization!,
        analysis: { ...snapshot.normalization!.analysis!, projectUnit: E.encode("{") },
      },
    ];
    for (const normalization of cases) {
      const caseRoot = baseCopy();
      await rewrite(caseRoot, { ...snapshot, normalization, clientCompileUnits });
      const restored = await restart(caseRoot);
      expect(restored.rejected).toBe(1);
      expect(restored.compileJobs).toBe(coldBaseline.compileJobs);
      // The staged link scans the altered owner's code for the full module and its delta
      // before recipe admission rejects it; the cold retry then scans the accepted output.
      expect(restored.chunkScanJobs).toBe(coldBaseline.chunkScanJobs + 2);
      expect(restored.parsedSourceUnits).toBe(coldBaseline.parsedSourceUnits);
      const edited = await countsDuring(() => successorOf(restored.history, restored.host, 3));
      expect(edited.value.accepted).toEqual(coldBaseline.successor);
      // The rejected attempt leaves no stored closure analysis behind for the cold retry.
      for (const work of [restored.work, edited.work])
        expect(work.get("nf-core.closure-analysis.restored") ?? 0).toBe(0);
      await restored.history.close();
    }
  }, 300_000);

  test("rejects a restored link scan that changes the linked client module and links cold", async () => {
    const { snapshot } = base;
    let altered = false;
    const clientCompileUnits = snapshot.clientCompileUnits.map((bytes) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as unknown[][];
      const parts = rows.find(
        (row) => row[0] === "scan-v1" && (row[2] as unknown[]).includes("scopeSlices"),
      );
      if (parts === undefined || altered) return bytes;
      const output = parts[2] as unknown[];
      const events = output.indexOf("events");
      expect(events % 2).toBe(1);
      output[events + 1] = ["a!", "restore-poison"];
      altered = true;
      return E.encode(JSON.stringify(rows));
    });
    expect(altered).toBe(true);
    const root = baseCopy();
    await rewrite(root, { ...snapshot, clientCompileUnits });
    const restored = await restart(root);
    expect(restored.rejected).toBe(1);
    expect(restored.compileJobs).toBe(coldBaseline.compileJobs);
    expect((await successorOf(restored.history, restored.host, 3)).accepted).toEqual(
      coldBaseline.successor,
    );
    await restored.history.close();
  }, 300_000);

  test("compiles and counts unreadable compile units", async () => {
    const { snapshot } = base;
    const root = baseCopy();
    await rewrite(
      root,
      Object.freeze({
        ...snapshot,
        clientCompileUnits: Object.freeze([E.encode('[["b3:0"]]')]),
      }),
    );
    const restored = await restart(root);
    expect(restored.rejected).toBe(1);
    expect(restored.compileJobs).toBeGreaterThan(0);
    await successorOf(restored.history, restored.host, 3);
    await restored.history.close();
  }, 300_000);

  test("derives cold facts and counts a hash-valid stored normal form that does not fit", async () => {
    const { snapshot } = base;
    const normalization = snapshot.normalization!;
    type Unit = { nfId: string; sidecar: Record<string, unknown> & { path: string } };
    const units = normalization.units.map(
      (bytes) => JSON.parse(new TextDecoder().decode(bytes)) as Unit,
    );
    const main = units.findIndex((unit) => unit.sidecar.path === "app/main.tsx");
    const withMain = (change: (unit: Unit) => Unit) =>
      Object.freeze({
        ...snapshot,
        normalization: Object.freeze({
          ...normalization,
          units: Object.freeze(
            units.map((unit, index) =>
              E.encode(JSON.stringify(index === main ? change(structuredClone(unit)) : unit)),
            ),
          ),
        }),
      });
    const cases = [
      // A span table with one entry more than the NF has nodes: the restore entry point refuses it.
      withMain((unit) => {
        (unit.sidecar.spans as number[]).push(0);
        return unit;
      }),
    ];
    for (const tampered of cases) {
      const caseRoot = baseCopy();
      await rewrite(caseRoot, tampered);
      const restored = await restart(caseRoot);
      expect(restored.rejected).toBe(1);
      expect(restored.parsedSourceUnits).toBe(coldBaseline.parsedSourceUnits);
      await successorOf(restored.history, restored.host, 3);
      await restored.history.close();
    }
  }, 300_000);

  test("rejects incomplete analysis once and starts its successor from complete cold facts", async () => {
    const { snapshot } = base;
    const normalization = snapshot.normalization!;
    const analysis = normalization.analysis!;
    const cases = [
      { ...analysis, units: analysis.units.slice(1) },
      { ...analysis, projectUnit: E.encode("{") },
      { ...analysis, units: [E.encode("{"), ...analysis.units.slice(1)] },
    ];
    for (const damaged of cases) {
      const caseRoot = baseCopy();
      await rewrite(caseRoot, {
        ...snapshot,
        normalization: { ...normalization, analysis: damaged },
      });
      const restored = await restart(caseRoot);
      expect(restored.rejected).toBe(1);
      expect(restored.parsedSourceUnits).toBe(coldBaseline.parsedSourceUnits);
      expect((await successorOf(restored.history, restored.host, 3)).accepted).toEqual(
        coldBaseline.successor,
      );
      await restored.history.close();
    }
  }, 300_000);

  test("recovers again on cold facts when restored owners name another client or server artifact", async () => {
    for (const side of ["client", "server"] as const) {
      const root = baseCopy();
      // Restored compile outputs and facts build owners whose artifact authority id differs
      // from the accepted record's: recovery rejects that attempt and retries every snapshot
      // family cold. The cold attempt runs no restore check.
      artifactAuthorityFault.remaining = 1;
      artifactAuthorityFault.side = side;
      let restored: Awaited<ReturnType<typeof restart>>;
      try {
        restored = await restart(root);
        expect(artifactAuthorityFault.remaining, side).toBe(0);
      } finally {
        artifactAuthorityFault.remaining = 0;
      }
      expect(restored.rejected, side).toBe(1);
      expect(restored.compileJobs, side).toBe(coldBaseline.compileJobs);
      expect(restored.parsedSourceUnits, side).toBe(coldBaseline.parsedSourceUnits);
      expect((await successorOf(restored.history, restored.host, 3)).accepted).toEqual(
        coldBaseline.successor,
      );
      await restored.history.close();
    }
  }, 300_000);

  test("restores compile units and holds KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH on another rebuilt artifact", async () => {
    const acceptedHistory = history();
    const first = await host(acceptedHistory);
    await committed(first, opening());
    const successor = await successorOf(acceptedHistory, first, 2);
    await first.flushAnalysisSnapshot();
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(loaded.snapshot.clientCompileUnits.length).toBeGreaterThan(0);
    await acceptedHistory.close();
    const root = historyRoots.get(acceptedHistory)!;
    const coldRoot = copyOf(root);
    const faultRoot = copyOf(root);
    const laterFaultRoot = copyOf(root);

    // The restart reuses the snapshot's compile units and normal form.
    const restored = await restart(root);
    const cold = await restart(coldRoot, { withoutSnapshot: true });
    expect(restored.rejected).toBe(0);
    expect(restored.compileJobs).toBe(0);
    expect(restored.parsedSourceUnits).toBe(0);
    expect(restored.work.get("client-executor.compile-jobs.promoted")).toBeGreaterThan(0);
    expect(cold.rejected).toBe(0);
    expect(cold.compileJobs).toBeGreaterThan(0);
    expect(cold.parsedSourceUnits).toBeGreaterThan(0);
    for (const value of [3, 4]) {
      const fromRestored = await successorOf(restored.history, restored.host, value);
      const fromCold = await successorOf(cold.history, cold.host, value);
      expect(fromRestored.accepted).toEqual(fromCold.accepted);
    }
    await restored.host.flushAnalysisSnapshot();
    await restored.history.close();
    await cold.history.close();

    // A restart after later edits recovers from the latest snapshot.
    const again = await restart(root);
    expect(again.rejected).toBe(0);
    expect(again.compileJobs).toBe(0);
    await successorOf(again.history, again.host, 5);
    await again.history.close();

    // The restore's artifact comparison passes, then the rebuilt-owner check reads another server
    // artifact: the attempt holds, promotes no restored output, and recovery reruns cold.
    artifactAuthorityFault.skip = 1;
    artifactAuthorityFault.remaining = 1;
    artifactAuthorityFault.side = "server";
    let later: Awaited<ReturnType<typeof restart>>;
    try {
      later = await restart(laterFaultRoot);
      expect([artifactAuthorityFault.skip, artifactAuthorityFault.remaining]).toEqual([0, 0]);
    } finally {
      artifactAuthorityFault.skip = artifactAuthorityFault.remaining = 0;
    }
    expect(later.rejected).toBe(1);
    expect(later.work.get("client-executor.compile-jobs.restored")).toBeGreaterThan(0);
    expect(later.work.get("client-executor.compile-jobs.promoted")).toBeUndefined();
    expect(later.compileJobs).toBe(cold.compileJobs);
    await later.history.close();

    // Cold recovery whose rebuilt server owner names another artifact holds.
    artifactAuthorityFault.remaining = 1;
    artifactAuthorityFault.side = "server";
    let held: Awaited<ReturnType<typeof restart>>;
    try {
      held = await restart(faultRoot, {
        withoutSnapshot: true,
        anyOutcome: true,
      });
      expect(artifactAuthorityFault.remaining).toBe(0);
    } finally {
      artifactAuthorityFault.remaining = 0;
    }
    expect(held.outcome).toEqual({
      kind: "held",
      diagnostics: [
        expect.objectContaining({
          code: "KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: {
              component: "accepted-artifact-reconstruction",
              reason: "server-artifact-authority",
              acceptedRevisionId: successor.accepted.acceptedRevisionId,
            },
          },
        }),
      ],
    });
    await held.history.close();
  }, 300_000);

  test("restores native SSR compile units and link scans, and recovers cold when a restored SSR output changes the server artifact", async () => {
    const ssr = ssrContext();
    // The island projection selects its library roots from a partitioned library link.
    const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
      name: "ssr-restore",
      specifiers: [],
    });
    const acceptedHistory = history();
    const first = await host(acceptedHistory, clientEcosystemBuilder);
    // Server-rendered only, without a library import: the island projection selects no library.
    const source = projectSource(1);
    await committed(
      first,
      Object.freeze({
        ...opening(),
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                'import { Value } from "./value";\n' +
                  "export default function App(){ return <main><Value/></main>; }\n",
              ),
            }),
            source.files[1]!,
          ]),
        }),
        derivationContext: ssr,
      }),
    );
    const successor = await successorOf(acceptedHistory, first, 2, ssr);
    await first.flushAnalysisSnapshot();
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    await acceptedHistory.close();
    const { snapshot } = loaded;
    const root = historyRoots.get(acceptedHistory)!;
    const coldRoot = copyOf(root);
    const poisonRoot = copyOf(root);
    const scanPoisonRoot = copyOf(root);

    // Both projections restore: the restart issues no compile job. Each restart is followed by
    // its first edit, before the next restart resets the process caches.
    const restored = await restart(root, { derivationContext: ssr, clientEcosystemBuilder });
    const restoredEdit = await countsDuring(() =>
      successorOf(restored.history, restored.host, 3, ssr),
    );
    const cold = await restart(coldRoot, {
      withoutSnapshot: true,
      derivationContext: ssr,
      clientEcosystemBuilder,
    });
    const coldEdit = await countsDuring(() => successorOf(cold.history, cold.host, 3, ssr));
    expect(restored.rejected).toBe(0);
    expect(restored.compileJobs).toBe(0);
    expect(cold.compileJobs).toBeGreaterThan(0);
    // The SSR owner links read their chunk scans and merged-module checks from the snapshot too.
    expect([restored.chunkScanJobs, restored.checkJobs]).toEqual([0, 0]);
    expect(cold.chunkScanJobs).toBeGreaterThan(0);
    expect(cold.checkJobs).toBeGreaterThan(0);
    // The accepted attempt's restored compile outputs and SSR owner link scans enter the process
    // stores, so the first edit issues the jobs it issues after a cold restart.
    expect(coldEdit.work.get("client-executor.compile-jobs.reused")).toBeGreaterThan(0);
    expect(restoredEdit.jobs).toEqual(coldEdit.jobs);
    expect(restoredEdit.work.get("client-executor.compile-jobs.issued")).toBe(
      coldEdit.work.get("client-executor.compile-jobs.issued"),
    );
    const fromRestored = restoredEdit.value;
    const fromCold = coldEdit.value;
    expect(fromRestored.accepted).toEqual(fromCold.accepted);
    await restored.history.close();
    await cold.history.close();

    // A changed SSR output keeps the browser module but changes the UI artifact the server
    // artifact names, so recovery rejects the restore and rebuilds every snapshot family cold.
    let altered = false;
    const clientCompileUnits = snapshot.clientCompileUnits.map((bytes) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as unknown[][];
      for (const row of rows) {
        const output = row[1] as unknown[];
        if (altered || row[0] === "scan-v1") continue;
        const code = output.indexOf("code");
        const text = String(output[code + 1]);
        if (!text.includes("@solidjs/web") || !text.includes('"</main>"')) continue;
        output[code + 1] = text.replace('"</main>"', '"restore-poison</main>"');
        altered = true;
      }
      return E.encode(JSON.stringify(rows));
    });
    expect(altered).toBe(true);
    await rewrite(poisonRoot, { ...snapshot, clientCompileUnits });
    const poisoned = await restart(poisonRoot, { derivationContext: ssr, clientEcosystemBuilder });
    expect(poisoned.rejected).toBe(1);
    // The rejected attempt promoted nothing: the retry compiles every declaration, and the first
    // edit issues what it issues after a cold restart.
    expect(poisoned.compileJobs).toBe(cold.compileJobs);
    const poisonedEdit = await countsDuring(() =>
      successorOf(poisoned.history, poisoned.host, 3, ssr),
    );
    expect(poisonedEdit.jobs).toEqual(coldEdit.jobs);
    expect(poisonedEdit.value.accepted).toEqual(fromCold.accepted);
    await poisoned.history.close();

    // A well-formed but wrong stored SSR owner-link scan (a body span one byte short) links
    // another owner module, so the server artifact differs and recovery rebuilds cold.
    let shifted = false;
    const scanShiftedUnits = snapshot.clientCompileUnits.map((bytes) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as unknown[][];
      // The island projection selects no client slot, so every scan-only unit is an SSR owner link's.
      if (shifted || !rows.every((row) => row[0] === "scan-v1")) return bytes;
      for (const row of rows) {
        const fields = row[2];
        if (shifted || !Array.isArray(fields)) continue;
        const body = fields.indexOf("body");
        if (body < 0 || !Array.isArray(fields[body + 1])) continue;
        const span = fields[body + 1] as unknown[];
        span[span.indexOf("end") + 1] = (span[span.indexOf("end") + 1] as number) - 1;
        shifted = true;
      }
      return E.encode(JSON.stringify(rows));
    });
    expect(shifted).toBe(true);
    await rewrite(scanPoisonRoot, { ...snapshot, clientCompileUnits: scanShiftedUnits });
    const scanPoisoned = await restart(scanPoisonRoot, {
      derivationContext: ssr,
      clientEcosystemBuilder,
    });
    expect(scanPoisoned.rejected).toBe(1);
    expect(scanPoisoned.compileJobs).toBe(cold.compileJobs);
    expect(scanPoisoned.chunkScanJobs).toBeGreaterThanOrEqual(cold.chunkScanJobs);
    const scanPoisonedEdit = await countsDuring(() =>
      successorOf(scanPoisoned.history, scanPoisoned.host, 3, ssr),
    );
    expect(scanPoisonedEdit.jobs).toEqual(coldEdit.jobs);
    expect(scanPoisonedEdit.value.accepted).toEqual(fromCold.accepted);
    await scanPoisoned.history.close();
  }, 300_000);

  test("restores SSR merge renames, and recovers cold when a stored rename changes the owner module", async () => {
    const ssr = ssrContext();
    const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
      name: "rename-restore",
      specifiers: [],
    });
    const acceptedHistory = history();
    const first = await host(acceptedHistory, clientEcosystemBuilder);
    const source = projectSource(1);
    const module = (path: string, text: string) =>
      Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
    const actionSource = (label: string) =>
      'import { action } from "@solidjs/router";\nimport { persist } from "./server";\n' +
      `export const saved = action(persist, "saved");\nexport const label = "${label}";\n`;
    // An action in its own module: its scope chunk and the SSR owner link's generated action
    // reference print one name, so the link renames the action reference.
    await committed(
      first,
      Object.freeze({
        ...opening(),
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            module(
              "app/main.tsx",
              'import { Save } from "./save";\nimport { Value } from "./value";\n' +
                "export default function App(){ return <main><Value/><Save/></main>; }\n",
            ),
            source.files[1]!,
            module(
              "app/server.ts",
              'export async function persist(title: string): Promise<string> { "use server"; return title.trim(); }\n',
            ),
            module("app/action.ts", actionSource("first")),
            module(
              "app/save.tsx",
              'import { useAction } from "@solidjs/router";\nimport { label, saved } from "./action";\n' +
                "export function Save(){ const save = useAction(saved); " +
                'return <button onClick={() => void save("x")}>{label}</button>; }\n',
            ),
          ]),
        }),
        derivationContext: ssr,
      }),
    );
    const successor = await successorOf(acceptedHistory, first, 2, ssr);
    await first.flushAnalysisSnapshot();
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    await acceptedHistory.close();
    const { snapshot } = loaded;
    const root = historyRoots.get(acceptedHistory)!;
    const coldRoot = copyOf(root);
    const poisonRoot = copyOf(root);
    /** Edit the action module: its SSR owner relinks with its rename-bearing chunk unchanged. */
    const renameEdit = async (run: { history: NativeAcceptedProjectHistory; host: Host }) => {
      const accepted = run.history.accepted();
      if (accepted === null) throw new Error("accepted revision required");
      const loaded = await run.history.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const prior = loaded.material.source.files.find((file) => file.path === "app/action.ts")!;
      const basis = run.host.acceptedSnapshot();
      if (basis === null) throw new Error("accepted snapshot unavailable");
      return committed(
        run.host,
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis,
            changes: Object.freeze([
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: prior.path,
                expectedContentHash: await sourceContentHash(prior.bytes),
                source: E.encode(actionSource("second")),
              }),
            ] as const),
          }),
          derivationContext: ssr,
        }),
      );
    };
    const renames = (work: ReadonlyMap<string, number>) => ({
      applied: work.get("client-executor.merge-rename.applied") ?? 0,
      reused: work.get("client-executor.merge-rename.reused") ?? 0,
      restored: work.get("client-executor.merge-rename.restored") ?? 0,
    });

    const restored = await restart(root, { derivationContext: ssr, clientEcosystemBuilder });
    const restoredEdit = await countsDuring(() => renameEdit(restored));
    const cold = await restart(coldRoot, {
      withoutSnapshot: true,
      derivationContext: ssr,
      clientEcosystemBuilder,
    });
    const coldEdit = await countsDuring(() => renameEdit(cold));
    const { applied: merges, reused: coldReused } = renames(cold.work);
    expect(merges).toBeGreaterThan(0);
    expect(renames(cold.work).restored).toBe(0);
    expect(restored.rejected).toBe(0);
    expect(renames(restored.work)).toEqual({
      applied: 0,
      reused: 0,
      restored: merges + coldReused,
    });
    // Accepted rows reach the process cache, so the first edit finds what a cold restart leaves:
    // its relink reuses the unchanged chunk's rewrite instead of running Babel.
    expect(renames(coldEdit.work)).toEqual({ applied: 0, reused: merges, restored: 0 });
    expect(renames(restoredEdit.work)).toEqual(renames(coldEdit.work));
    expect(renames(coldEdit.work).restored).toBe(0);
    expect(restoredEdit.jobs).toEqual(coldEdit.jobs);
    expect(restoredEdit.value.accepted).toEqual(coldEdit.value.accepted);
    await restored.history.close();
    await cold.history.close();

    // A wrong stored rewrite joins the SSR owner module, which the UI artifact names and the server
    // artifact names in turn: recovery rejects the restore and reruns cold, and nothing it read
    // reaches the process cache.
    let altered = 0;
    const clientCompileUnits = snapshot.clientCompileUnits.map((bytes) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as unknown[][];
      for (const row of rows) {
        const fields = row[2];
        if (row[0] !== "scan-v1" || !Array.isArray(fields) || !fields.includes("renames")) continue;
        const code = fields.indexOf("code") + 1;
        fields[code] = `${String(fields[code])}\nvoid "restore-poison";`;
        altered += 1;
      }
      return E.encode(JSON.stringify(rows));
    });
    expect(altered).toBeGreaterThan(0);
    await rewrite(poisonRoot, { ...snapshot, clientCompileUnits });
    const poisoned = await restart(poisonRoot, { derivationContext: ssr, clientEcosystemBuilder });
    expect(poisoned.rejected).toBe(1);
    expect(renames(poisoned.work).restored).toBeGreaterThan(0);
    // The attempt linked the wrong text; the cold rerun read none of it and ran Babel for each merge.
    expect(poisoned.scanCodes.some((code) => code.includes("restore-poison"))).toBe(true);
    expect(renames(poisoned.work).applied).toBe(merges);
    const poisonedEdit = await countsDuring(() => renameEdit(poisoned));
    expect(renames(poisonedEdit.work)).toEqual(renames(coldEdit.work));
    expect(poisonedEdit.scanCodes.some((code) => code.includes("restore-poison"))).toBe(false);
    expect(poisonedEdit.jobs).toEqual(coldEdit.jobs);
    expect(poisonedEdit.value.accepted).toEqual(coldEdit.value.accepted);
    await poisoned.history.close();
  }, 300_000);

  test("a restart of a Router with a server action skips route correspondence and edits as cold does", async () => {
    // The route component renders `app/value.tsx`, which every successor edits.
    const acceptedHistory = history();
    const first = await host(acceptedHistory);
    const source = projectSource(1);
    await committed(
      first,
      Object.freeze({
        ...opening(),
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                'import { action, createRouter } from "@solidjs/router";\n' +
                  'import { Value } from "./value";\n' +
                  'export async function saveValue(value: string): Promise<string> { "use server"; return value; }\n' +
                  "export const save = action(saveValue);\n" +
                  "export function Layout(props: { children?: any }) { return <main>{props.children}</main>; }\n" +
                  "export function Leaf() { return <section><Value/></section>; }\n" +
                  "const Router = createRouter({ routes: [{ component: Layout, children: [\n" +
                  '  { path: "/", component: Leaf }, { path: "/a/:id", component: Leaf }\n' +
                  "] }] });\n" +
                  "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
              ),
            }),
            source.files[1]!,
          ]),
        }),
      }),
    );
    const successor = await successorOf(acceptedHistory, first, 2);
    await first.flushAnalysisSnapshot();
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    await acceptedHistory.close();
    const root = historyRoots.get(acceptedHistory)!;
    const coldRoot = copyOf(root);
    const count = (work: ReadonlyMap<string, number>, name: string) => work.get(name) ?? 0;
    const correspondence = (work: ReadonlyMap<string, number>) => ({
      checked: count(work, "client-executor.router-correspondence.checked"),
      skipped: count(work, "client-executor.router-correspondence.skipped"),
    });

    const restored = await restart(root);
    const restoredEdit = await countsDuring(() => successorOf(restored.history, restored.host, 3));
    const cold = await restart(coldRoot, { withoutSnapshot: true });
    const coldEdit = await countsDuring(() => successorOf(cold.history, cold.host, 3));
    expect(restored.rejected).toBe(0);
    // Client input checks correspondence once cold; the guarded attempt skips it.
    expect(correspondence(cold.work)).toEqual({ checked: 1, skipped: 0 });
    expect(correspondence(restored.work)).toEqual({ checked: 0, skipped: 1 });
    expect(restoredEdit.value.accepted).toEqual(coldEdit.value.accepted);
    await restored.history.close();
    await cold.history.close();
  }, 300_000);

  test("a restart of a file-routed SSR project with islands is accepted and redoes no analysis", async () => {
    // File pages type the generated `virtual:file-routes` module only when the checker's roster
    // requests the router's `/fs` root.
    const routerChecker = fileRoutesCheckerFactory;
    const { id: _id, ...base } = contextFor(routerChecker);
    const ssr = resolvedDerivationContextV1({
      ...base,
      admissionConfiguration: {
        ...base.admissionConfiguration,
        ssr: true,
        routing: { directory: "src/routes", pages: "files" as const },
      },
    });
    const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
      name: "restore-acceptance",
      specifiers: [],
    });
    const module = (path: string, text: string) =>
      Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
    const fixture = (path: string) => FILE_ROUTE_SOURCES.find((row) => row.path === path)!;
    // Two pages from the file-route fixture, each under its layout so the server renders the
    // levels, an island on each page. The islands' canonical path order (badge, counter)
    // differs from their client partition order; the first island calls the server function.
    const page = (path: string, name: string, before: string, island: string) =>
      module(
        `src/routes/${path}`,
        before +
          fixture(`src/routes/${path}`).source.replace(
            `<section>${name}{props.children}</section>`,
            island.replace("$", name),
          ),
      );
    const files = [
      module("src/router.ts", fixture("src/router.ts").source),
      module(
        "app/main.tsx",
        'import { Router } from "../src/router";\nimport "./styles.css";\n' +
          'export default function App(){ return <Router>{(props) => <main class="p-4">{props.children}</main>}</Router>; }\n',
      ),
      Object.freeze({
        path: "app/styles.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".p-4 { padding: 1rem; }\n"),
      }),
      module("src/routes/people.tsx", fixture("src/routes/people.tsx").source),
      page(
        "people/index.tsx",
        "Everyone",
        'import { Badge } from "../../../app/badge";\n',
        "<section>$<Badge/>{props.children}</section>",
      ),
      module("src/routes/(shop).tsx", fixture("src/routes/(shop).tsx").source),
      page(
        "(shop)/cart.tsx",
        "Cart",
        'import { Counter } from "../../../app/counter";\n',
        "<section>$<Counter/>{props.children}</section>",
      ),
      module(
        "app/badge.tsx",
        'import { createSignal } from "solid-js";\nimport { persist } from "./server";\n' +
          "export function Badge(){ const [on, setOn] = createSignal(false); " +
          'return <b onClick={() => { setOn(!on()); void persist("x"); }}>{on() ? "on" : "off"}</b>; }\n',
      ),
      // An action in its own module: its scope chunk and the SSR owner link's generated action
      // reference print one name, so the link renames the action reference (a merge rename).
      module(
        "app/action.ts",
        'import { action } from "@solidjs/router";\nimport { persist } from "./server";\n' +
          'export const saved = action(persist, "saved");\n',
      ),
      module(
        "app/counter.tsx",
        'import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\n' +
          'import { saved } from "./action";\n' +
          "export function Counter(){ const save = useAction(saved); const [n, setN] = createSignal(1); " +
          'return <button onClick={() => { setN(n() + 1); void save("x"); }}>{n()}</button>; }\n',
      ),
      // A server module with no operation row of its own, so its artifact piece restores.
      module(
        "app/clean.ts",
        "export function clean(title: string): string { return title.trim(); }\n",
      ),
      module(
        "app/server.ts",
        'import { clean } from "./clean";\n' +
          'export async function persist(title: string): Promise<string> { "use server"; return clean(title); }\n',
      ),
    ];
    const acceptedHistory = history();
    const first = await host(acceptedHistory, clientEcosystemBuilder, undefined, routerChecker);
    // Assessment is the cold complete preparation: it builds one roster, and the seal binds it
    // without a rebuild.
    const cold = await countsDuring(() =>
      first.authoring.assess(
        Object.freeze({
          ...opening(),
          source: Object.freeze({ revision: 1 as const, files: Object.freeze(files) }),
          derivationContext: ssr,
        }),
        signal,
      ),
    );
    if (cold.value.kind !== "ready") throw new Error(JSON.stringify(cold.value));
    expect({
      rosterBuilds: cold.work.get("atlas.authored-site-roster.builds") ?? 0,
      sealRosterRebuilds: cold.work.get("service.ui-seal.roster-rebuilt") ?? 0,
    }).toEqual({ rosterBuilds: 1, sealRosterRebuilds: 0 });
    const accepted = await first.authoring.commit(cold.value.candidate, undefined, signal, "agent");
    if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
    await first.flushAnalysisSnapshot();
    await acceptedHistory.close();

    const restored = await restart(historyRoots.get(acceptedHistory)!, {
      derivationContext: ssr,
      clientEcosystemBuilder,
      checkerBackendFactory: routerChecker,
    });
    const count = (name: string) => restored.work.get(`client-executor.${name}`) ?? 0;
    // Payload copies of the history object kinds the record material load reads (`findRequest`,
    // `loadRecordMaterial`, artifact pairing). Other readers of the closure still copy theirs.
    const recordMaterialKinds = [
      "sidecar",
      "normalized-root",
      "prepared-revision",
      "artifact",
      "correspondence",
      "correspondence-part",
      "part-tree-node",
      "style-object",
    ];
    const objectCopies = Object.fromEntries(
      recordMaterialKinds.flatMap((kind) => {
        const copied = restored.work.get(`history.object-bytes-copied.${kind}`);
        return copied === undefined ? [] : [[kind, copied]];
      }),
    );
    // Every counter a restored restart leaves at zero. A later stage adds its counters here.
    expect({
      rejected: restored.rejected,
      compileJobs: restored.compileJobs,
      chunkScanJobs: restored.chunkScanJobs,
      checkJobs: restored.checkJobs,
      coldServerEmissions: restored.serverEmissions.cold,
      closureParses: count("ui-closure-parse.parsed"),
      projectionChecks: count("ui-projection-check.checked"),
      parsedSourceUnits: restored.parsedSourceUnits,
      sealRosterRebuilds: restored.work.get("service.ui-seal.roster-rebuilt") ?? 0,
      rosterBuilds: restored.work.get("atlas.authored-site-roster.builds") ?? 0,
      objectCopies,
      styleCorpusBuilds: restored.work.get("service.style-corpus.builds") ?? 0,
      styleDiscoveries: restored.work.get("service.style-discovery.runs") ?? 0,
      // The server artifact reproduces the accepted id: hashed once, not admitted, not decoded.
      artifactAdmissions: restored.work.get("server-host.admit-preview-artifact") ?? 0,
      artifactHashes: restored.work.get("server-host.artifact-codec-hash.calls") ?? 0,
      artifactDecodes: restored.work.get("server-host.artifact-codec-decode") ?? 0,
      checkerStarts: restored.work.get("installed-checker.backend-starts") ?? 0,
      mergeRenamesApplied: count("merge-rename.applied"),
      mergeRenamesRestored: count("merge-rename.restored"),
      callableAnalyses: restored.serverCallableAnalyses,
      serverAnalysisCold: restored.work.get("service.server-analysis.modules.cold") ?? 0,
      serverAnalysisRestored: restored.work.get("service.server-analysis.modules.restored") ?? 0,
      serverAnalysisAdopted: restored.work.get("service.server-analysis.modules.adopted") ?? 0,
      ...serverPartWork(restored.work),
    }).toEqual({
      rejected: 0,
      compileJobs: 0,
      chunkScanJobs: 0,
      checkJobs: 0,
      coldServerEmissions: 0,
      closureParses: 0,
      projectionChecks: 0,
      parsedSourceUnits: 0,
      sealRosterRebuilds: 0,
      rosterBuilds: 1,
      objectCopies: {},
      styleCorpusBuilds: 1,
      styleDiscoveries: 1,
      artifactAdmissions: 0,
      artifactHashes: 1,
      artifactDecodes: 0,
      checkerStarts: 0,
      // The action module's one rename comes back from a stored row, without Babel.
      mergeRenamesApplied: 0,
      mergeRenamesRestored: 1,
      callableAnalyses: 0,
      serverAnalysisCold: 0,
      // Every module restores its store summary; the rest of its parts derive at their first read.
      serverAnalysisRestored: files.filter((file) => file.kind === "module").length,
      serverAnalysisAdopted: 0,
      routeMetadataCold: 0,
      routeMetadataRestored: 1,
      serverPiecesCold: 0,
      serverPiecesRestored: 2,
      ownerPiecesResealed: 0,
      ownerPiecesRestored: 7,
    });
    await restored.history.close();
  }, 300_000);

  // `App` renders `<Router/>`, so every component is on the client and the project has both browser
  // links. The UI plan seal reuses the cold emit's whole-client link rather than linking it again
  // without stored scans, and the snapshot stores the scans of both links.
  test("a restart of an SSR project whose App renders the Router links the client once and scans nothing", async () => {
    const routerChecker = fileRoutesCheckerFactory;
    const { id: _id, ...base } = contextFor(routerChecker);
    const ssr = resolvedDerivationContextV1({
      ...base,
      admissionConfiguration: {
        ...base.admissionConfiguration,
        ssr: true,
        routing: { directory: "src/routes", pages: "files" as const },
      },
    });
    const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
      name: "restore-acceptance-router-app",
      specifiers: [],
    });
    const module = (path: string, text: string) =>
      Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
    const fixture = (path: string) => FILE_ROUTE_SOURCES.find((row) => row.path === path)!;
    const files = [
      module("src/router.ts", fixture("src/router.ts").source),
      module(
        "app/main.tsx",
        'import { Router } from "../src/router";\nimport { format } from "./format";\n' +
          'export default function App(){ return <main title={format("app")}><Router/></main>; }\n',
      ),
      module(
        "app/format.ts",
        "export function format(title: string): string { return title.trim(); }\n",
      ),
      module("src/routes/people.tsx", fixture("src/routes/people.tsx").source),
      module("src/routes/people/index.tsx", fixture("src/routes/people/index.tsx").source),
      module("src/routes/(shop).tsx", fixture("src/routes/(shop).tsx").source),
      module("src/routes/(shop)/cart.tsx", fixture("src/routes/(shop)/cart.tsx").source),
    ];
    const acceptedHistory = history();
    const first = await host(acceptedHistory, clientEcosystemBuilder, undefined, routerChecker);
    const cold = await countsDuring(() =>
      first.authoring.assess(
        Object.freeze({
          ...opening(),
          source: Object.freeze({ revision: 1 as const, files: Object.freeze(files) }),
          derivationContext: ssr,
        }),
        signal,
      ),
    );
    if (cold.value.kind !== "ready") throw new Error(JSON.stringify(cold.value));
    expect(cold.work.get("client-executor.client-whole-link.linked")).toBe(1);
    const accepted = await first.authoring.commit(cold.value.candidate, undefined, signal, "agent");
    if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
    await first.flushAnalysisSnapshot();
    await acceptedHistory.close();

    const restored = await restart(historyRoots.get(acceptedHistory)!, {
      derivationContext: ssr,
      clientEcosystemBuilder,
      checkerBackendFactory: routerChecker,
    });
    expect({
      rejected: restored.rejected,
      compileJobs: restored.compileJobs,
      chunkScanJobs: restored.chunkScanJobs,
      checkJobs: restored.checkJobs,
      wholeLinks: restored.work.get("client-executor.client-whole-link.linked") ?? 0,
      mergeRenamesApplied: restored.work.get("client-executor.merge-rename.applied") ?? 0,
    }).toEqual({
      rejected: 0,
      compileJobs: 0,
      chunkScanJobs: 0,
      checkJobs: 0,
      wholeLinks: 1,
      mergeRenamesApplied: 0,
    });
    await restored.history.close();
  }, 300_000);

  /**
   * The module shape of a `tools/work-counters/live-edit.mjs --generate-only 1 --delivery ssr`
   * project, by hand in the harness: per page a server module, its Router action, a client island,
   * a server-only helper and a server-owned page, under one `createRouter` table, declared in the
   * entry or (`table: "module"`) in its own module the entry renders.
   */
  const liveEditSource = (pages: number, edited = "", table: "entry" | "module" = "entry") => {
    const module = (path: string, text: string) =>
      Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
    const files = [];
    for (let i = 0; i < pages; i += 1) {
      files.push(
        module(
          `src/ops${i}.ts`,
          `"use esm";\nimport { GET } from "@solidjs/web/server-functions";\n` +
            `export async function save${i}(id: string): Promise<boolean> { "use server"; return id.length > ${i}; }\n` +
            `export const load${i} = GET(async (key: string): Promise<string> => { "use server"; return key + "-value ${i}"; });\n`,
        ),
        module(
          `src/action${i}.ts`,
          `import { action } from "@solidjs/router";\nimport { save${i} } from "./ops${i}";\n` +
            `export const act${i} = action(save${i}, "act${i}");\n`,
        ),
        module(
          `src/button${i}.tsx`,
          `import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\n` +
            `import { act${i} } from "./action${i}";\n` +
            `export function Button${i}() {\n  const run = useAction(act${i});\n  const [n, setN] = createSignal(0);\n` +
            `  return <button id="button${i}" onClick={() => { setN(n() + 1); void run("a"); }}>{"button ${i}${i === 0 ? edited : ""} " + n()}</button>;\n}\n`,
        ),
        module(
          `src/format${i}.ts`,
          `export function heading${i}(label: string): string { return "title " + label; }\n`,
        ),
        module(
          `src/page${i}.tsx`,
          `import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n` +
            `import { load${i} } from "./ops${i}";\nimport { heading${i} } from "./format${i}";\nimport { Button${i} } from "./button${i}";\n\n` +
            `const q${i} = query(load${i}, "q${i}");\n\nexport function Page${i}() {\n  const value = createMemo(() => q${i}("k"));\n  return (\n` +
            `    <article id="page${i}">\n      <h1 id="title${i}">{heading${i}("${i}")}</h1>\n      <p id="value${i}">{value()}</p>\n      <Button${i} />\n    </article>\n  );\n}\n`,
        ),
      );
    }
    const tableDir = table === "entry" ? "../src/" : "./";
    files.push(
      module(
        table === "entry" ? "app/main.tsx" : "src/app.tsx",
        `import "${tableDir}App.css";\nimport { createRouter, type RouteSectionProps } from "@solidjs/router";\n` +
          Array.from(
            { length: pages },
            (_, i) => `import { Page${i} } from "${tableDir}page${i}";\n`,
          ).join("") +
          `\nexport function Shell(props: RouteSectionProps) {\n  return <div id="shell"><nav><a id="home" href="/p0">p0</a></nav>{props.children}</div>;\n}\n\n` +
          `const Router = createRouter({ routes: [{ component: Shell, children: [\n` +
          Array.from(
            { length: pages },
            (_, i) => `  { path: "/p${i}", component: Page${i} },\n`,
          ).join("") +
          `] }] });\n` +
          `export default function App() { return <Router>{(props) => props.children}</Router>; }\n`,
      ),
      ...(table === "entry"
        ? []
        : [
            module(
              "app/main.tsx",
              `import App from "../src/app";\nexport default function Main() { return <App />; }\n`,
            ),
          ]),
      Object.freeze({
        path: "src/App.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".p-4 { padding: 1rem; }\n"),
      }),
    );
    return Object.freeze({ revision: 1 as const, files: Object.freeze(files) });
  };

  test("a restart of a live-edit project redoes no server analysis, and its first edit matches a cold restart's", async () => {
    const pages = 4;
    const routerChecker = checkerFactory;
    const { id: _id, ...base } = contextFor(routerChecker);
    const derivationContext = resolvedDerivationContextV1({
      ...base,
      admissionConfiguration: { ...base.admissionConfiguration, ssr: true },
    });
    const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
      name: "live-edit-restart",
      specifiers: [],
    });
    const acceptedHistory = history();
    const first = await host(acceptedHistory, clientEcosystemBuilder, undefined, routerChecker);
    await committed(
      first,
      Object.freeze({ ...opening(), source: liveEditSource(pages), derivationContext }),
    );
    await first.flushAnalysisSnapshot();
    await acceptedHistory.close();
    const options = {
      derivationContext,
      clientEcosystemBuilder,
      checkerBackendFactory: routerChecker,
    };
    const root = historyRoots.get(acceptedHistory)!;
    const modules = pages * 5 + 1;
    const analysisWork = (work: ReadonlyMap<string, number>) =>
      Object.fromEntries(
        [...work]
          .filter(([name]) =>
            /^service\.(server-analysis|server-emission|server-artifact-pieces|server-route-metadata)\.(modules|parts)\.|^service\.ui-seal\.owner-pieces\./.test(
              name,
            ),
          )
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    /** A cold restart holds lazy parts derived; a restored one derives them at the first read. */
    const coldEquivalent = (work: ReadonlyMap<string, number>) => {
      const counts = new Map<string, number>();
      for (const [name, count] of Object.entries(analysisWork(work))) {
        if (name.includes(".parts.")) continue;
        const same = name.replace(/\.modules\.materialized$/u, ".modules.reused");
        counts.set(same, (counts.get(same) ?? 0) + count);
      }
      return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)));
    };
    const edit = async (run: { host: Host; history: NativeAcceptedProjectHistory }) => {
      const basis = run.host.acceptedSnapshot();
      if (basis === null) throw new Error("accepted snapshot unavailable");
      const before = liveEditSource(pages).files.find((file) => file.path === "src/button0.tsx")!;
      const after = liveEditSource(pages, " edited").files.find(
        (file) => file.path === before.path,
      )!;
      return countsDuring(async () =>
        committed(
          run.host,
          Object.freeze({
            kind: "project-source" as const,
            change: Object.freeze({
              kind: "source-change" as const,
              version: 1 as const,
              basis,
              changes: Object.freeze([
                Object.freeze({
                  operation: "replace-source-unit" as const,
                  path: before.path,
                  expectedContentHash: await sourceContentHash(before.bytes),
                  source: after.bytes,
                }),
              ] as const),
            }),
            derivationContext,
          }),
        ),
      );
    };
    const cold = await restart(copyOf(root), { ...options, withoutSnapshot: true });
    const editedCold = await edit(cold);
    await cold.history.close();
    // Last, as a fresh process: the restart resets what the cold run's edit cached.
    const restoredRoot = copyOf(root);
    const restored = await restart(restoredRoot, options);
    const owners = restored.work.get("service.ui-seal.owner-pieces.restored") ?? 0;
    expect(owners).toBeGreaterThan(0);
    expect(restored.rejected).toBe(0);
    // A page's operations and helper modules have server artifact parts.
    const serverModules = pages * 2;
    expect(analysisWork(restored.work)).toEqual({
      "service.server-analysis.modules.restored": modules,
      "service.server-analysis.parts.adopted-lazy": modules * 3,
      "service.server-analysis.parts.assembled": pages * 3 + 1,
      "service.server-artifact-pieces.modules.restored": serverModules,
      "service.server-emission.modules.restored": serverModules,
      "service.server-route-metadata.modules.restored": serverModules,
      "service.ui-seal.owner-pieces.resealed": 0,
      "service.ui-seal.owner-pieces.restored": owners,
      "service.ui-seal.owner-pieces.reused": 0,
    });
    expect(restored.serverCallableAnalyses).toBe(0);
    const editedRestored = await edit(restored);
    expect(coldEquivalent(editedRestored.work)).toEqual(coldEquivalent(editedCold.work));
    expect(editedRestored.work.get("service.server-analysis.parts.materialized")).toBeGreaterThan(
      0,
    );
    expect(editedRestored.jobs).toEqual(editedCold.jobs);
    expect(editedRestored.value.accepted).toEqual(editedCold.value.accepted);
    // A flush after a warm edit, whose projection covered only its owners, stores the whole frame.
    await restored.host.flushAnalysisSnapshot();
    await restored.history.close();
    const again = await restart(restoredRoot, options);
    expect(again.rejected).toBe(0);
    expect(analysisWork(again.work)).toMatchObject({
      "service.server-analysis.modules.restored": modules,
      "service.server-artifact-pieces.modules.restored": serverModules,
      "service.ui-seal.owner-pieces.resealed": 0,
    });
    expect(again.work.get("service.server-analysis.modules.cold") ?? 0).toBe(0);
    await again.history.close();
  }, 600_000);

  describe("first edit parity with a cold restart", () => {
    const pages = 2;
    const INLINE =
      'import { query } from "@solidjs/router";\n' +
      'const inlined = query(async (): Promise<string> => { "use server"; return "inline"; }, "inlined");\n' +
      "export function Inline() { return <em>{inlined()}</em>; }\n";
    /**
     * The live-edit project, its `createRouter` table in its own module, with an inline server
     * function under its first page, which the table module's own closure does not reach.
     */
    const paritySource = () => {
      const base = liveEditSource(pages, "", "module");
      return Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          ...base.files.map((file) =>
            file.path !== "src/page0.tsx"
              ? file
              : Object.freeze({
                  ...file,
                  bytes: E.encode(
                    new TextDecoder()
                      .decode(file.bytes)
                      .replace("\n\nconst q0", '\nimport { Inline } from "./inline";\n\nconst q0')
                      .replace("<Button0 />", "<Button0 /><Inline />"),
                  ),
                }),
          ),
          Object.freeze({
            path: "src/inline.tsx",
            kind: "module" as const,
            bytes: E.encode(INLINE),
          }),
        ]),
      });
    };
    const moduleWork = (work: ReadonlyMap<string, number>) => {
      const counts = new Map<string, number>();
      for (const [name, count] of work) {
        if (
          !/^service\.(server-analysis|server-emission|server-artifact-pieces|server-route-metadata)\.modules\.|^service\.ui-seal\.owner-pieces\./.test(
            name,
          )
        ) {
          continue;
        }
        // A cold restart holds these parts derived; a restored one derives them at this first read.
        const same = name.replace(/\.modules\.materialized$/u, ".modules.reused");
        counts.set(same, (counts.get(same) ?? 0) + count);
      }
      return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)));
    };
    /** The Router render edge count of each module of a frame's table. */
    const renderEdgeCounts = (bytes: Uint8Array) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as [string, ...unknown[]][];
      const at = (slot: unknown) => rows[(slot as [number])[0]]!;
      const field = (row: readonly unknown[], key: string) => row[row.indexOf(key) + 1];
      const root = rows.find((row) => row.includes("renderEdges"))!;
      return Object.fromEntries(
        at(field(root, "renderEdges"))
          .slice(1)
          .map((slot) => {
            const [, path, part] = at(slot);
            return [path, at(field(at(part), "rows")).length - 1];
          }),
      );
    };
    let fixture: {
      root: string;
      options: Parameters<typeof restart>[1] & {
        derivationContext: ResolvedDerivationContextV1;
      };
    };
    beforeAll(async () => {
      const routerChecker = checkerFactory;
      const { id: _id, ...base } = contextFor(routerChecker);
      const derivationContext = resolvedDerivationContextV1({
        ...base,
        admissionConfiguration: { ...base.admissionConfiguration, ssr: true },
      });
      const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
        name: "first-edit-parity",
        specifiers: [],
      });
      const acceptedHistory = history();
      const first = await host(acceptedHistory, clientEcosystemBuilder, undefined, routerChecker);
      await committed(
        first,
        Object.freeze({ ...opening(), source: paritySource(), derivationContext }),
      );
      await first.flushAnalysisSnapshot();
      await acceptedHistory.close();
      const root = mkdtempSync(join(tmpdir(), "karst-analysis-snapshot-parity-"));
      suiteRoots.push(root);
      cpSync(historyRoots.get(acceptedHistory)!, root, { recursive: true });
      fixture = {
        root,
        options: {
          derivationContext,
          clientEcosystemBuilder,
          checkerBackendFactory: routerChecker,
        },
      };
    }, 600_000);

    /** A page text edit of `run`'s accepted revision, with its work counts. */
    const pageEdit = async (run: { host: Host }) => {
      const basis = run.host.acceptedSnapshot();
      if (basis === null) throw new Error("accepted snapshot unavailable");
      const before = paritySource().files.find((file) => file.path === "src/page0.tsx")!;
      return countsDuring(async () =>
        committed(
          run.host,
          Object.freeze({
            kind: "project-source" as const,
            change: Object.freeze({
              kind: "source-change" as const,
              version: 1 as const,
              basis,
              changes: Object.freeze([
                Object.freeze({
                  operation: "replace-source-unit" as const,
                  path: before.path,
                  expectedContentHash: await sourceContentHash(before.bytes),
                  source: E.encode(
                    new TextDecoder()
                      .decode(before.bytes)
                      .replace("{value()}</p>", "{value()} edited</p>"),
                  ),
                }),
              ] as const),
            }),
            derivationContext: fixture.options.derivationContext,
          }),
        ),
      );
    };

    test("the warm item leaves the first edit nothing to materialize, with the same ids", async () => {
      const cold = await restart(copyOf(fixture.root), {
        ...fixture.options,
        withoutSnapshot: true,
      });
      // A restart without a restored frame adopted no lazy part.
      expect(await cold.host.materializeServerAnalysisParts(new AbortController().signal)).toEqual({
        kind: "none",
      });
      const editedCold = await pageEdit(cold);
      await cold.history.close();
      const restored = await restart(copyOf(fixture.root), fixture.options);
      const live = new AbortController().signal;
      const warmed = await countsDuring(() => restored.host.materializeServerAnalysisParts(live));
      expect(warmed.value).toEqual({ kind: "completed" });
      expect(warmed.work.get("service.server-analysis.parts.materialized")).toBeGreaterThan(0);
      expect(await restored.host.materializeServerAnalysisParts(live)).toEqual({ kind: "none" });
      const edited = await pageEdit(restored);
      expect(edited.work.get("service.server-analysis.parts.materialized") ?? 0).toBe(0);
      expect(edited.work.get("service.server-analysis.modules.materialized") ?? 0).toBe(0);
      expect(moduleWork(edited.work)).toEqual(moduleWork(editedCold.work));
      expect(edited.jobs).toEqual(editedCold.jobs);
      expect(edited.value.accepted).toEqual(editedCold.value.accepted);
      await restored.history.close();
    }, 300_000);

    test("an edit during the warm item is accepted with the same ids, and the item stops", async () => {
      const cold = await restart(copyOf(fixture.root), {
        ...fixture.options,
        withoutSnapshot: true,
      });
      const editedCold = await pageEdit(cold);
      await cold.history.close();
      const restored = await restart(copyOf(fixture.root), fixture.options);
      const warming = restored.host.materializeServerAnalysisParts(new AbortController().signal);
      const edited = await pageEdit(restored);
      expect(edited.value.accepted).toEqual(editedCold.value.accepted);
      expect(edited.jobs).toEqual(editedCold.jobs);
      const stopped = await warming;
      expect(["cancelled", "completed"]).toContain(stopped.kind);
      await restored.history.close();
    }, 300_000);

    test("the warm item stops on abort and a later read derives what it left", async () => {
      const cold = await restart(copyOf(fixture.root), {
        ...fixture.options,
        withoutSnapshot: true,
      });
      const editedCold = await pageEdit(cold);
      await cold.history.close();
      const restored = await restart(copyOf(fixture.root), fixture.options);
      const controller = new AbortController();
      const warming = restored.host.materializeServerAnalysisParts(controller.signal);
      controller.abort();
      expect(await warming).toEqual({ kind: "cancelled" });
      const edited = await pageEdit(restored);
      expect(edited.work.get("service.server-analysis.parts.materialized")).toBeGreaterThan(0);
      expect(edited.value.accepted).toEqual(editedCold.value.accepted);
      await restored.history.close();
    }, 300_000);

    test.each<[string, string, (text: string) => string]>([
      ["a server module", "src/ops0.ts", (text) => text.replace('"-value 0"', '"-value 0 edited"')],
      [
        "a page's text",
        "src/page0.tsx",
        (text) => text.replace("{value()}</p>", "{value()} edited</p>"),
      ],
      [
        "a route, changing the Router's render edges",
        "src/app.tsx",
        (text) =>
          text
            .replace("component: Page1", "component: Page0")
            .replace('<div id="shell">', '<div id="shell"><Page1 />'),
      ],
      [
        "an inline server function",
        "src/inline.tsx",
        (text) => text.replace('return "inline"', 'return "inline edited"'),
      ],
    ])(
      "an edit of %s",
      async (name, path, change) => {
        const edit = async (run: { host: Host }) => {
          const basis = run.host.acceptedSnapshot();
          if (basis === null) throw new Error("accepted snapshot unavailable");
          const before = paritySource().files.find((file) => file.path === path)!;
          const text = new TextDecoder().decode(before.bytes);
          const source = change(text);
          expect(source).not.toBe(text);
          return countsDuring(async () =>
            committed(
              run.host,
              Object.freeze({
                kind: "project-source" as const,
                change: Object.freeze({
                  kind: "source-change" as const,
                  version: 1 as const,
                  basis,
                  changes: Object.freeze([
                    Object.freeze({
                      operation: "replace-source-unit" as const,
                      path,
                      expectedContentHash: await sourceContentHash(before.bytes),
                      source: E.encode(source),
                    }),
                  ] as const),
                }),
                derivationContext: fixture.options.derivationContext,
              }),
            ),
          );
        };
        const cold = await restart(copyOf(fixture.root), {
          ...fixture.options,
          withoutSnapshot: true,
        });
        const editedCold = await edit(cold);
        await cold.history.close();
        // Last, as a fresh process: the restart resets what the cold run's edit cached.
        const root = copyOf(fixture.root);
        const restored = await restart(root, fixture.options);
        expect(restored.rejected).toBe(0);
        const before = await restored.history.loadAnalysisSnapshot(restored.history.accepted()!);
        if (before.kind !== "loaded") throw new Error(before.kind);
        const editedRestored = await edit(restored);
        expect(moduleWork(editedRestored.work)).toEqual(moduleWork(editedCold.work));
        expect(editedRestored.jobs).toEqual(editedCold.jobs);
        expect(editedRestored.value.accepted).toEqual(editedCold.value.accepted);
        await restored.host.flushAnalysisSnapshot();
        const after = await restored.history.loadAnalysisSnapshot(editedRestored.value.accepted);
        if (after.kind !== "loaded") throw new Error(after.kind);
        if (name.startsWith("a route")) {
          expect(renderEdgeCounts(before.snapshot.serverAnalysisFrame!)["src/app.tsx"]).toBe(0);
          expect(renderEdgeCounts(after.snapshot.serverAnalysisFrame!)["src/app.tsx"]).toBe(1);
        }
        await restored.history.close();
        const again = await restart(root, fixture.options);
        expect(again.rejected).toBe(0);
        expect(again.work.get("service.server-analysis.modules.cold") ?? 0).toBe(0);
        await again.history.close();
      },
      600_000,
    );
  });

  describe("a stored server-analysis frame", () => {
    /** The frame table's rows: `[kind, key, slot, key, slot, ...]` for an object. */
    type FrameRow = [string, ...unknown[]];
    const frameRows = (bytes: Uint8Array) =>
      JSON.parse(new TextDecoder().decode(bytes)) as FrameRow[];
    /** The frame with one object slot under `key` set, for each slot `change` gives a value. */
    const alterations = (
      bytes: Uint8Array,
      key: string,
      change: (slot: unknown, rows: FrameRow[], row: FrameRow) => unknown,
    ): Uint8Array[] => {
      const altered: Uint8Array[] = [];
      frameRows(bytes).forEach((shape, index) => {
        if (!"oOnN".includes(shape[0])) return;
        for (let at = 1; at < shape.length; at += 2) {
          if (shape[at] !== key) continue;
          const rows = frameRows(bytes);
          const row = rows[index]!;
          const next = change(row[at + 1], rows, row);
          if (next === undefined) continue;
          row[at + 1] = next;
          altered.push(E.encode(JSON.stringify(rows)));
        }
      });
      if (altered.length === 0) throw new Error(`no frame slot under ${key}`);
      return altered;
    };
    /** Empty a non-empty list slot. */
    const emptied = (slot: unknown, rows: FrameRow[]) => {
      if (!Array.isArray(slot) || typeof slot[0] !== "number") return undefined;
      const target = rows[slot[0]]!;
      if (!"aA".includes(target[0]) || target.length === 1) return undefined;
      rows.push(["A"]);
      return [rows.length - 1];
    };
    /** The rows reachable from slots under the object keys `keys`. */
    const rowsUnder = (rows: FrameRow[], keys: readonly string[]) => {
      const reached = new Set<number>();
      const walk = (slot: unknown) => {
        if (!Array.isArray(slot) || typeof slot[0] !== "number" || reached.has(slot[0])) return;
        reached.add(slot[0]);
        rows[slot[0]]!.slice(1).forEach(walk);
      };
      for (const row of rows) {
        if (!"oOnN".includes(row[0])) continue;
        for (let at = 1; at < row.length; at += 2) {
          if (keys.includes(row[at] as string)) walk(row[at + 1]);
        }
      }
      return reached;
    };
    /** The live-edit project with a query read one render edge below its first page. */
    const frameSource = () => {
      const base = liveEditSource(2);
      return Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          ...base.files.map((file) =>
            file.path !== "src/page0.tsx"
              ? file
              : Object.freeze({
                  ...file,
                  bytes: E.encode(
                    new TextDecoder()
                      .decode(file.bytes)
                      .replace("\n\nconst q0", '\nimport { Reader } from "./reader";\n\nconst q0')
                      .replace("<Button0 />", "<Button0 /><Reader />"),
                  ),
                }),
          ),
          Object.freeze({
            path: "src/reader.tsx",
            kind: "module" as const,
            bytes: E.encode(
              'import { query } from "@solidjs/router";\nimport { load0 } from "./ops0";\n' +
                'const read = query(load0, "read");\nexport function Reader() { return <p>{read("k")}</p>; }\n',
            ),
          }),
        ]),
      });
    };
    let fixture: {
      root: string;
      snapshot: Parameters<NativeAcceptedProjectHistory["writeAnalysisSnapshot"]>[0];
      frame: Uint8Array;
      options: Parameters<typeof restart>[1];
      accepted: Awaited<ReturnType<typeof committed>>["accepted"];
    };
    beforeAll(async () => {
      const routerChecker = checkerFactory;
      const { id: _id, ...base } = contextFor(routerChecker);
      const derivationContext = resolvedDerivationContextV1({
        ...base,
        admissionConfiguration: { ...base.admissionConfiguration, ssr: true },
      });
      const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
        name: "server-frame-poison",
        specifiers: [],
      });
      const acceptedHistory = history();
      const first = await host(acceptedHistory, clientEcosystemBuilder, undefined, routerChecker);
      const accepted = await committed(
        first,
        Object.freeze({ ...opening(), source: frameSource(), derivationContext }),
      );
      await first.flushAnalysisSnapshot();
      const loaded = await acceptedHistory.loadAnalysisSnapshot(accepted.accepted);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      await acceptedHistory.close();
      const root = mkdtempSync(join(tmpdir(), "karst-analysis-snapshot-frame-"));
      suiteRoots.push(root);
      cpSync(historyRoots.get(acceptedHistory)!, root, { recursive: true });
      if (loaded.snapshot.serverAnalysisFrame === undefined) throw new Error("no stored frame");
      fixture = {
        root,
        snapshot: loaded.snapshot,
        frame: loaded.snapshot.serverAnalysisFrame,
        options: {
          derivationContext,
          clientEcosystemBuilder,
          checkerBackendFactory: routerChecker,
        },
        accepted: accepted.accepted,
      };
    }, 600_000);
    // Every case restarts the same project, and a rejected frame retries every snapshot family cold,
    // so each restart compiles and scans the same declaration and chunk jobs again. Run each job
    // once: a repeat gets the first reply through the worker codec
    // (`structuredCloneClientTransformPort`), a fresh output equal to what the pure op returns.
    // `restart` still counts every job issued. The cases assert the restore guard, not compiles.
    let restorePort: (() => void) | undefined;
    beforeAll(() => {
      const port = clientTransformPort();
      const replies = new Map<string, ClientTransformReply>();
      const jobKey = (job: Parameters<typeof clientCompileJobKeyV1>[0]) => {
        const own = job.attachmentBindings === undefined ? clientCompileJobKeyV1(job) : undefined;
        if (own === undefined) return undefined;
        const linked = [...new Set([...job.urls.keys(), ...(job.limits?.keys() ?? [])])].sort();
        return `${own}:${JSON.stringify([...job.slotIds].sort())}:${clientCompileJobLinkKeyV1(linked, job)}`;
      };
      const scanKey = (job: { readonly code: string; readonly filename: string }) =>
        Object.keys(job).length === 2 ? `${job.filename}\0${job.code}` : undefined;
      const memo: ClientTransformPort = {
        run(op, input) {
          const key =
            op === "compileDeclaration"
              ? jobKey(input as Parameters<typeof clientCompileJobKeyV1>[0])
              : op === "chunkScan"
                ? scanKey(input as { code: string; filename: string })
                : undefined;
          if (key === undefined) return port.run(op, input);
          return new Promise((resolve) => {
            let reply = replies.get(`${op}:${key}`);
            if (reply === undefined) {
              reply = handleClientTransformRequest(
                structuredClone(encodeClientTransformRequest(op, input)),
              );
              replies.set(`${op}:${key}`, reply);
            }
            resolve(decodeClientTransformReply(structuredClone(reply), op) as never);
          });
        },
      };
      restorePort = installClientTransformPort(memo);
    });
    afterAll(() => restorePort?.());
    const restartWithFrame = async (serverAnalysisFrame: Uint8Array) => {
      const root = copyOf(fixture.root);
      await rewrite(root, { ...fixture.snapshot, serverAnalysisFrame });
      return restart(root, fixture.options);
    };

    const poisoned = () => "restorePoison";
    // Each slot alone. Every fact here reaches an artifact id the restore guard compares.
    test.each<[string, string, (slot: unknown, rows: FrameRow[], row: FrameRow) => unknown]>([
      ["an operation row's version", "operationVersion", poisoned],
      [
        "a UI placement",
        "placement",
        (slot) => (slot === "server" ? "client" : slot === "client" ? "server" : undefined),
      ],
      ["a query in the witness census", "queryId", poisoned],
      [
        "a server reference",
        "serverReferenceId",
        (_slot, rows, row) =>
          // The query reference projection and source authorities are not compared (the spec names them).
          rowsUnder(rows, ["nativeRouterQueryReferences", "sourceAuthorities"]).has(
            rows.indexOf(row),
          )
            ? undefined
            : "restorePoison",
      ],
      ["the witness's action emission occurrences", "occurrenceIds", emptied],
      ["the action emission and census uses", "uses", emptied],
      ["the server reference and census bindings", "bindings", emptied],
      ["the server references", "references", emptied],
      ["the server reference occurrences", "occurrences", emptied],
      ["the Router actions", "actions", emptied],
      [
        "the Router action roots",
        "roots",
        (slot, rows, row) =>
          rowsUnder(rows, ["analyses"]).has(rows.indexOf(row)) ? undefined : emptied(slot, rows),
      ],
      [
        "the witness's server references",
        "serverReferences",
        (slot, rows, row) => (row.includes("census") ? emptied(slot, rows) : undefined),
      ],
      ["the Router action emission", "emission", emptied],
      ["the query census", "queries", emptied],
      ["the query sources", "sources", emptied],
      ["the executable operation rows", "serverOperations", emptied],
      ["the UI declarations", "declarations", emptied],
      ["the UI crossings", "crossings", emptied],
      ["the UI reveal candidates", "revealCandidates", emptied],
      ["the canonical project correspondence", "canonicalProjectCorrespondence", poisoned],
      ["the compile project correspondence", "compileProjectCorrespondence", poisoned],
    ])(
      "altered %s rejects through the compared ids and recovers cold",
      async (_name, key, change) => {
        for (const frame of alterations(fixture.frame, key, change)) {
          const run = await restartWithFrame(frame);
          expect(run.rejected).toBe(1);
          expect(run.outcome.kind).toBe("recovered");
          expect(run.work.get("service.server-analysis.modules.cold") ?? 0).toBeGreaterThan(0);
          expect(run.history.accepted()?.acceptedRevisionId).toBe(
            fixture.accepted.acceptedRevisionId,
          );
          await run.history.close();
        }
      },
      600_000,
    );

    test("altered render edges on the way to a query read reject through the compared ids", async () => {
      const rows = frameRows(fixture.frame);
      const at = (slot: unknown) => rows[(slot as [number])[0]]!;
      const root = rows.find((row) => row.includes("renderEdges"))!;
      const entry = at(root[root.indexOf("renderEdges") + 1])
        .slice(1)
        .map(at)
        .find((tuple) => tuple[1] === "src/page0.tsx")!;
      const part = at(entry[2]);
      const list = part.indexOf("rows") + 1;
      expect(at(part[list]).length).toBeGreaterThan(1);
      rows.push(["A"]);
      part[list] = [rows.length - 1];
      const run = await restartWithFrame(E.encode(JSON.stringify(rows)));
      expect(run.rejected).toBe(1);
      await run.history.close();
    }, 300_000);

    test("an operation row's altered source path rejects through the compared ids", async () => {
      const rows = frameRows(fixture.frame);
      const root = rows.find((row) => row.includes("derivation"))!;
      const at = (slot: unknown) => rows[(slot as [number])[0]]!;
      const derivation = at(root[root.indexOf("derivation") + 1]);
      for (const entry of at(derivation[derivation.indexOf("rows") + 1]).slice(1)) {
        const altered = frameRows(fixture.frame);
        altered[(entry as [number])[0]]![2] = "src/format0.ts";
        const run = await restartWithFrame(E.encode(JSON.stringify(altered)));
        expect(run.rejected).toBe(1);
        await run.history.close();
      }
    }, 300_000);

    test.each<[string, (rows: FrameRow[]) => void]>([
      [
        "a frame with a field the code does not list",
        (rows) => {
          rows[0]!.push("addedField", 1);
        },
      ],
      [
        "a frame without a field the code requires",
        (rows) => {
          const at = rows[0]!.indexOf("renderEdges");
          rows[0]!.splice(at, 2);
        },
      ],
      [
        "a closure with a field the code does not list",
        (rows) => {
          rows.find((row) => row.includes("reachedDeclarations"))!.push("addedField", 1);
        },
      ],
      [
        "an operation row without a field the code requires",
        (rows) => {
          const row = rows.find((candidate) => candidate.includes("operationVersion"))!;
          row.splice(row.indexOf("operationVersion"), 2);
        },
      ],
    ])(
      "%s rejects at decode",
      async (_name, change) => {
        const rows = frameRows(fixture.frame);
        change(rows);
        const run = await restartWithFrame(E.encode(JSON.stringify(rows)));
        expect(run.rejected).toBe(1);
        expect(run.work.get("service.server-analysis.modules.restored") ?? 0).toBe(0);
        await run.history.close();
      },
      300_000,
    );

    test("a snapshot without one restores the rest and derives server analysis cold", async () => {
      const root = copyOf(fixture.root);
      const { serverAnalysisFrame: _frame, ...frameless } = fixture.snapshot;
      await rewrite(root, frameless);
      const run = await restart(root, fixture.options);
      expect(run.rejected).toBe(0);
      expect(run.outcome.kind).toBe("recovered");
      expect(run.compileJobs).toBe(0);
      expect(run.work.get("service.server-analysis.modules.restored") ?? 0).toBe(0);
      expect(run.work.get("service.server-analysis.modules.cold") ?? 0).toBeGreaterThan(0);
      expect(run.work.get("service.server-artifact-pieces.modules.restored") ?? 0).toBeGreaterThan(
        0,
      );
      // The requested flush of a clean close stores the frame under the same accepted revision.
      await run.host.flushAnalysisSnapshot();
      const loaded = await run.history.loadAnalysisSnapshot(fixture.accepted);
      if (loaded.kind !== "loaded") throw new Error(loaded.kind);
      expect(loaded.snapshot.serverAnalysisFrame).toBeDefined();
      await run.history.close();
      const again = await restart(root, fixture.options);
      expect(again.rejected).toBe(0);
      expect(again.work.get("service.server-analysis.modules.restored") ?? 0).toBeGreaterThan(0);
      expect(again.work.get("service.server-analysis.modules.cold") ?? 0).toBe(0);
      await again.history.close();
    }, 300_000);

    test("a changed byte of its entry fails the entry's hash and restores nothing", async () => {
      const root = copyOf(fixture.root);
      const database = new DatabaseSync(join(root, "history.sqlite"));
      const objectId = hashCanonicalId("b3:", fixture.frame);
      const poisoned = fixture.frame.slice();
      poisoned[poisoned.length - 2] = poisoned[poisoned.length - 2]! ^ 1;
      try {
        expect(
          database
            .prepare(
              "UPDATE canonical_objects SET bytes = ? WHERE namespace = 'project-analysis-entry' AND object_id = ?",
            )
            .run(poisoned, objectId).changes,
        ).toBe(1);
      } finally {
        database.close();
      }
      const run = await restart(root, fixture.options);
      expect(run.rejected).toBe(1);
      expect(run.work.get("service.server-analysis.modules.restored") ?? 0).toBe(0);
      expect(run.compileJobs).toBeGreaterThan(0);
      await run.history.close();
    }, 300_000);

    test("a malformed frame counts once, derives the analysis and keeps the other lists", async () => {
      const run = await restartWithFrame(E.encode("[]"));
      expect(run.rejected).toBe(1);
      expect(run.work.get("service.server-analysis.modules.restored") ?? 0).toBe(0);
      expect(run.work.get("service.server-analysis.modules.cold") ?? 0).toBeGreaterThan(0);
      expect(run.compileJobs).toBe(0);
      expect(serverPartWork(run.work).serverPiecesRestored).toBeGreaterThan(0);
      await run.history.close();
    }, 300_000);
  });

  describe("server artifact pieces, route metadata and UI owner pieces", () => {
    const source = (title: string) => {
      const module = (path: string, text: string) =>
        Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
      const base = projectSource(1);
      return Object.freeze({
        ...base,
        files: Object.freeze([
          module(
            "app/main.tsx",
            'import { Save } from "./save";\nimport { Value } from "./value";\n' +
              "export default function App(){ return <main><Value/><Save/></main>; }\n",
          ),
          base.files[1]!,
          module(
            "app/clean.ts",
            "export function clean(title: string): string { return title.trim(); }\n",
          ),
          module(
            "app/server.ts",
            'import { clean } from "./clean";\n' +
              'export async function persist(title: string): Promise<string> { "use server"; return clean(title); }\n',
          ),
          module(
            "app/save.tsx",
            'import { persist } from "./server";\n' +
              `export function Save(){ return <button onClick={() => void persist("x")}>${title}</button>; }\n`,
          ),
        ]),
      });
    };
    const partWork = (work: ReadonlyMap<string, number>) =>
      Object.fromEntries(
        [...work]
          .filter(
            ([name]) =>
              name.startsWith("service.server-artifact-pieces.modules.") ||
              name.startsWith("service.server-route-metadata.modules.") ||
              name.startsWith("service.ui-seal.owner-pieces."),
          )
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    /** Edit the island: every other owner, server module and route keeps its retained parts. */
    const edit = async (run: { history: NativeAcceptedProjectHistory; host: Host }) => {
      const accepted = run.history.accepted();
      if (accepted === null) throw new Error("accepted revision required");
      const loaded = await run.history.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const prior = loaded.material.source.files.find((file) => file.path === "app/save.tsx")!;
      const basis = run.host.acceptedSnapshot();
      if (basis === null) throw new Error("accepted snapshot unavailable");
      return countsDuring(async () =>
        committed(
          run.host,
          Object.freeze({
            kind: "project-source" as const,
            change: Object.freeze({
              kind: "source-change" as const,
              version: 1 as const,
              basis,
              changes: Object.freeze([
                Object.freeze({
                  operation: "replace-source-unit" as const,
                  path: prior.path,
                  expectedContentHash: await sourceContentHash(prior.bytes),
                  source: source("second").files.find((file) => file.path === prior.path)!.bytes,
                }),
              ] as const),
            }),
            derivationContext: parts.derivationContext,
          }),
        ),
      );
    };
    let parts: {
      root: string;
      snapshot: Awaited<ReturnType<typeof acceptedWithSnapshot>>["snapshot"];
      derivationContext: ResolvedDerivationContextV1;
      clientEcosystemBuilder: EcosystemBundleBuilder;
      coldRestart: ReturnType<typeof serverPartWork>;
      coldEdit: Awaited<ReturnType<typeof edit>>;
    };
    beforeAll(async () => {
      const derivationContext = ssrContext();
      const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
        name: "server-parts-restore",
        specifiers: [],
      });
      const acceptedHistory = history();
      const first = await host(acceptedHistory, clientEcosystemBuilder);
      const accepted = await committed(
        first,
        Object.freeze({ ...opening(), source: source("first"), derivationContext }),
      );
      await first.flushAnalysisSnapshot();
      const loaded = await acceptedHistory.loadAnalysisSnapshot(accepted.accepted);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      await acceptedHistory.close();
      const root = mkdtempSync(join(tmpdir(), "karst-analysis-snapshot-parts-"));
      suiteRoots.push(root);
      cpSync(historyRoots.get(acceptedHistory)!, root, { recursive: true });
      const cold = await restart(copyOf(root), {
        withoutSnapshot: true,
        derivationContext,
        clientEcosystemBuilder,
      });
      parts = {
        root,
        snapshot: loaded.snapshot,
        derivationContext,
        clientEcosystemBuilder,
        coldRestart: serverPartWork(cold.work),
        coldEdit: undefined as never,
      };
      parts.coldEdit = await edit(cold);
      await cold.history.close();
    }, 600_000);
    const restartWith = async (snapshot: typeof parts.snapshot) => {
      const root = copyOf(parts.root);
      await rewrite(root, snapshot);
      return restart(root, {
        derivationContext: parts.derivationContext,
        clientEcosystemBuilder: parts.clientEcosystemBuilder,
      });
    };
    /** The work of a recovery whose restore was rejected, then its first edit against a cold one. */
    const expectRecoveredCold = async (run: Awaited<ReturnType<typeof restartWith>>) => {
      expect(run.rejected).toBe(1);
      // The rerun encoded every module cold.
      expect(serverPartWork(run.work).serverPiecesCold).toBeGreaterThanOrEqual(
        parts.coldRestart.serverPiecesCold,
      );
      // The edit reuses every part it leaves alone. A poisoned one left in a process cache would
      // join the edit's artifacts, so its accepted ids would differ from a cold restart's edit.
      const edited = await edit(run);
      expect(partWork(edited.work)).toEqual(partWork(parts.coldEdit.work));
      expect(edited.value.accepted).toEqual(parts.coldEdit.value.accepted);
      await run.history.close();
    };

    test("restore instead of deriving, and the first edit matches a cold restart's", async () => {
      expect(parts.coldRestart).toMatchObject({
        routeMetadataRestored: 0,
        serverPiecesRestored: 0,
        ownerPiecesRestored: 0,
      });
      expect(parts.coldRestart.routeMetadataCold).toBeGreaterThan(0);
      expect(parts.coldRestart.ownerPiecesResealed).toBeGreaterThan(1);
      const { snapshot } = parts;
      // The top-level statements of two modules, each module's in order, and the one operation row.
      const rows = snapshot.serverPieces.map((piece) => piece.row);
      const statementRows = rows.filter((row) => row[3] === undefined);
      expect([...new Set(statementRows.map((row) => row[0]))]).toEqual([
        "app/clean.ts",
        "app/server.ts",
      ]);
      expect(statementRows.length).toBeGreaterThan(2);
      expect(rows.filter((row) => row[3] !== undefined).map((row) => row[0])).toEqual([
        "app/server.ts",
      ]);
      const restored = await restart(copyOf(parts.root), {
        derivationContext: parts.derivationContext,
        clientEcosystemBuilder: parts.clientEcosystemBuilder,
      });
      expect(restored.rejected).toBe(0);
      expect(serverPartWork(restored.work)).toEqual({
        routeMetadataCold: 0,
        routeMetadataRestored: parts.coldRestart.routeMetadataCold,
        serverPiecesCold: 0,
        serverPiecesRestored: 2,
        ownerPiecesResealed: 0,
        ownerPiecesRestored: parts.coldRestart.ownerPiecesResealed,
      });
      const edited = await edit(restored);
      const coldWork = partWork(parts.coldEdit.work);
      expect(coldWork["service.ui-seal.owner-pieces.reused"]).toBeGreaterThan(0);
      expect(coldWork).toMatchObject({
        "service.server-artifact-pieces.modules.reused": 2,
        "service.server-route-metadata.modules.reused": parts.coldRestart.routeMetadataCold,
      });
      expect(partWork(edited.work)).toEqual(coldWork);
      expect(edited.jobs).toEqual(parts.coldEdit.jobs);
      expect(edited.value.accepted).toEqual(parts.coldEdit.value.accepted);
      await restored.history.close();
    }, 300_000);

    test("a wrong stored server piece changes the artifact's piece reference and rejects", async () => {
      const run = await restartWith({
        ...parts.snapshot,
        serverPieces: parts.snapshot.serverPieces.map(({ row, bytes }) => {
          // The row keeps its module id, so the restore uses the piece; its id is its new content.
          const altered = E.encode(
            `${new TextDecoder().decode(bytes).slice(0, -1)},"restorePoison":1}`,
          );
          const id = hashCanonicalId("b3:", altered);
          return {
            row:
              row[3] === undefined
                ? ([row[0], row[1], id] as const)
                : ([row[0], row[1], id, row[3]] as const),
            bytes: altered,
          };
        }),
      });
      await expectRecoveredCold(run);
    }, 300_000);

    test.each<[string, (route: Record<string, unknown>) => object]>([
      ["params", (route) => ({ ...route, params: ["restorePoison"] })],
      [
        "envelope",
        (route) => ({
          ...route,
          envelope: { ...(route.envelope as object), restorePoison: true },
        }),
      ],
      [
        "handler export",
        (route) => ({
          ...route,
          handler: {
            ...(route.handler as object),
            export: "restorePoison",
            id: "nf:decl:restorePoison@app/server.ts",
          },
        }),
      ],
      ["path", (route) => ({ ...route, path: "restorePoison" })],
      [
        "handler module",
        (route) => ({
          ...route,
          handler: { ...(route.handler as object), module: "restorePoison" },
        }),
      ],
      [
        "handler id",
        (route) => ({ ...route, handler: { ...(route.handler as object), id: "restorePoison" } }),
      ],
    ])(
      "a wrong stored route's %s rejects",
      async (_field, alter) => {
        const run = await restartWith({
          ...parts.snapshot,
          serverRoutes: parts.snapshot.serverRoutes.map(([path, version, metadata]) => {
            const value = metadata as { routes: Record<string, unknown>[] };
            return [path, version, { ...value, routes: value.routes.map(alter) }] as const;
          }),
        });
        await expectRecoveredCold(run);
      },
      300_000,
    );

    test("a stored route module with a route the derivation lacks rejects", async () => {
      const run = await restartWith({
        ...parts.snapshot,
        serverRoutes: parts.snapshot.serverRoutes.map(([path, version, metadata]) => {
          const value = metadata as { routes: Record<string, unknown>[] };
          return [
            path,
            version,
            {
              ...value,
              routes: [
                ...value.routes,
                { ...value.routes[0], path: "app/server.ts/restorePoison" },
              ],
            },
          ] as const;
        }),
      });
      await expectRecoveredCold(run);
    }, 300_000);

    test("a stored route module's extra entity rejects", async () => {
      const run = await restartWith({
        ...parts.snapshot,
        serverRoutes: parts.snapshot.serverRoutes.map(([path, version, metadata]) => {
          const value = metadata as { entities: unknown[] };
          return [
            path,
            version,
            {
              ...value,
              entities: [...value.entities, { stmt: "entity", name: "RestorePoison", fields: [] }],
            },
          ] as const;
        }),
      });
      await expectRecoveredCold(run);
    }, 300_000);

    test.each<[string, "sites" | "slots", (row: Record<string, unknown>) => object]>([
      ["site reasons", "sites", (row) => ({ ...row, reasons: ["restore-poison"] })],
      ["site recovery", "sites", (row) => ({ ...row, recovery: "authored-error" })],
      ["site client slot", "sites", (row) => ({ ...row, clientSlot: null })],
      [
        "slot occurrence",
        "slots",
        (row) => ({
          ...row,
          occurrence: { ...(row.occurrence as object), siteId: "restorePoison" },
        }),
      ],
    ])(
      "a wrong stored owner piece's %s rejects",
      async (_field, list, alter) => {
        const run = await restartWith({
          ...parts.snapshot,
          uiOwnerPieces: parts.snapshot.uiOwnerPieces.map(([path, piece]) => {
            const value = piece as Record<string, Record<string, unknown>[]>;
            return [path, { ...value, [list]: value[list]!.map(alter) }] as const;
          }),
        });
        expect(run.work.get("service.ui-seal.owner-pieces.restored")).toBeGreaterThan(0);
        await expectRecoveredCold(run);
      },
      300_000,
    );

    type OwnerPiece = Record<"sites" | "slots" | "regions", unknown[]>;
    /** The snapshot's owner pieces of two owners whose pieces have site rows. */
    const ownersWithSites = () => {
      const owners = parts.snapshot.uiOwnerPieces.filter(
        ([, piece]) => (piece as OwnerPiece).sites.length > 0,
      );
      expect(owners.length).toBeGreaterThanOrEqual(2);
      return [owners[0]!, owners[1]!] as const;
    };

    test("owner pieces swapped between their owners reject", async () => {
      const [a, b] = ownersWithSites();
      const run = await restartWith({
        ...parts.snapshot,
        uiOwnerPieces: parts.snapshot.uiOwnerPieces.map(([path, piece]) => {
          if (path === a[0]) return [path, b[1]] as const;
          if (path === b[0]) return [path, a[1]] as const;
          return [path, piece] as const;
        }),
      });
      await expectRecoveredCold(run);
    }, 300_000);

    test("a site row moved to another owner's piece rejects", async () => {
      const [a, b] = ownersWithSites();
      const from = b[1] as OwnerPiece;
      const to = a[1] as OwnerPiece;
      const run = await restartWith({
        ...parts.snapshot,
        uiOwnerPieces: parts.snapshot.uiOwnerPieces.map(([path, piece]) => {
          if (path === a[0]) return [path, { ...to, sites: [...to.sites, from.sites[0]] }] as const;
          if (path === b[0]) return [path, { ...from, sites: from.sites.slice(1) }] as const;
          return [path, piece] as const;
        }),
      });
      await expectRecoveredCold(run);
    }, 300_000);

    test("a malformed stored list is not used, counts once and reruns nothing", async () => {
      const malformedOwners = await restartWith({
        ...parts.snapshot,
        uiOwnerPieces: parts.snapshot.uiOwnerPieces.map(([path]) => [path, { sites: [] }] as const),
      });
      expect(malformedOwners.rejected).toBe(1);
      expect(serverPartWork(malformedOwners.work).ownerPiecesRestored).toBe(0);
      // The other lists still restored: nothing reran cold.
      expect(serverPartWork(malformedOwners.work).routeMetadataRestored).toBeGreaterThan(0);
      expect(serverPartWork(malformedOwners.work).serverPiecesRestored).toBeGreaterThan(0);
      await malformedOwners.history.close();

      const [first] = parts.snapshot.serverPieces;
      const malformedPieces = await restartWith({
        ...parts.snapshot,
        // Statement rows of one path that name two modules.
        serverPieces: [
          first!,
          { ...first!, row: [first!.row[0], `${first!.row[1]}x`, first!.row[2]] as const },
        ],
      });
      expect(malformedPieces.rejected).toBe(1);
      expect(serverPartWork(malformedPieces.work).serverPiecesRestored).toBe(0);
      expect(serverPartWork(malformedPieces.work).routeMetadataRestored).toBeGreaterThan(0);
      expect(serverPartWork(malformedPieces.work).ownerPiecesRestored).toBeGreaterThan(0);
      await malformedPieces.history.close();
    }, 300_000);

    test("an interpreted route restores through the server record, and its wrong field rejects", async () => {
      const module = (path: string, text: string) =>
        Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
      const base = source("first");
      const interpretedSource = Object.freeze({
        ...base,
        files: Object.freeze([
          ...base.files,
          module(
            "app/linked.ts",
            '"use server";\n"use interpreter";\n' +
              'export function linkedValue(): string { return "linked"; }\n',
          ),
        ]),
      });
      const acceptedHistory = history();
      const first = await host(acceptedHistory, parts.clientEcosystemBuilder);
      const accepted = await committed(
        first,
        Object.freeze({
          ...opening(),
          source: interpretedSource,
          derivationContext: parts.derivationContext,
        }),
      );
      await first.flushAnalysisSnapshot();
      const loaded = await acceptedHistory.loadAnalysisSnapshot(accepted.accepted);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      await acceptedHistory.close();
      const root = mkdtempSync(join(tmpdir(), "karst-analysis-snapshot-interpreted-"));
      suiteRoots.push(root);
      cpSync(historyRoots.get(acceptedHistory)!, root, { recursive: true });
      const context = {
        derivationContext: parts.derivationContext,
        clientEcosystemBuilder: parts.clientEcosystemBuilder,
      };
      const linked = loaded.snapshot.serverRoutes.find(([path]) => path === "app/linked.ts");
      expect((linked![2] as { routes: unknown[] }).routes).toHaveLength(1);

      const restored = await restart(copyOf(root), context);
      expect(restored.rejected).toBe(0);
      expect(serverPartWork(restored.work).routeMetadataCold).toBe(0);
      await restored.history.close();

      const alterations: readonly ((route: Record<string, unknown>) => object)[] = [
        (route) => ({ ...route, params: ["restorePoison"] }),
        (route) => ({ ...route, envelope: { ...(route.envelope as object), restorePoison: true } }),
      ];
      for (const alter of alterations) {
        const poisoned = copyOf(root);
        await rewrite(poisoned, {
          ...loaded.snapshot,
          serverRoutes: loaded.snapshot.serverRoutes.map(([path, version, metadata]) => {
            if (path !== "app/linked.ts") return [path, version, metadata] as const;
            const value = metadata as { routes: Record<string, unknown>[] };
            return [path, version, { ...value, routes: value.routes.map(alter) }] as const;
          }),
        });
        const run = await restart(poisoned, context);
        expect(run.rejected).toBe(1);
        expect(serverPartWork(run.work).routeMetadataCold).toBeGreaterThan(0);
        await run.history.close();
      }
    }, 600_000);
  });

  describe("checker open off recovery", () => {
    type CheckerBackend = InstalledCheckerVerdictBackendV1;
    type BackendHook<K extends "open" | "adopt" | "prepare"> = (
      ...args: [CheckerBackend, ...Parameters<CheckerBackend[K]>]
    ) => ReturnType<CheckerBackend[K]>;
    /** The test checker with its starts, opens and adoptions counted and its calls replaceable. */
    const countingChecker = (
      hooks: {
        firstCreate?: Awaited<ReturnType<ProjectInstalledCheckerBackendFactoryV1["create"]>>;
        open?: BackendHook<"open">;
        adopt?: BackendHook<"adopt">;
        prepare?: BackendHook<"prepare">;
        candidateTypingsPublisher?: ProjectInstalledCheckerBackendFactoryV1["candidateTypingsPublisher"];
      } = {},
    ) => {
      const counts = { creates: 0, opens: 0, adopts: 0 };
      const factory: ProjectInstalledCheckerBackendFactoryV1 = Object.freeze({
        authorityId: checkerFactory.authorityId,
        servingProjection: checkerFactory.servingProjection,
        acquisitionWork: checkerFactory.acquisitionWork,
        ...(hooks.candidateTypingsPublisher === undefined
          ? {}
          : { candidateTypingsPublisher: hooks.candidateTypingsPublisher }),
        async create() {
          counts.creates += 1;
          if (counts.creates === 1 && hooks.firstCreate !== undefined) return hooks.firstCreate;
          const created = await checkerFactory.create();
          if (created.kind !== "ready") return created;
          const backend = created.backend;
          const wrapped: CheckerBackend = Object.freeze({
            authorityId: backend.authorityId,
            open(openInput: Parameters<CheckerBackend["open"]>[0], openSignal?: AbortSignal) {
              counts.opens += 1;
              return hooks.open === undefined
                ? backend.open(openInput, openSignal)
                : hooks.open(backend, openInput, openSignal);
            },
            adopt(adoptInput: Parameters<CheckerBackend["adopt"]>[0], adoptSignal?: AbortSignal) {
              counts.adopts += 1;
              return hooks.adopt === undefined
                ? backend.adopt(adoptInput, adoptSignal)
                : hooks.adopt(backend, adoptInput, adoptSignal);
            },
            prepare(
              prepareInput: Parameters<CheckerBackend["prepare"]>[0],
              prepareSignal?: AbortSignal,
            ) {
              return hooks.prepare === undefined
                ? backend.prepare(prepareInput, prepareSignal)
                : hooks.prepare(backend, prepareInput, prepareSignal);
            },
            settle: backend.settle.bind(backend),
            close: backend.close.bind(backend),
            get closed() {
              return backend.closed;
            },
          });
          return Object.freeze({ ...created, backend: wrapped });
        },
      });
      return { counts, factory };
    };
    const restartWith = async (factory: ProjectInstalledCheckerBackendFactoryV1) =>
      restart((await acceptedWithSnapshot()).root, { checkerBackendFactory: factory });
    const editOf = async (restored: Awaited<ReturnType<typeof restart>>, value: number) =>
      successorRequest(restored.history, restored.host.acceptedSnapshot()!, value);
    const releaseReady = async (
      restored: Awaited<ReturnType<typeof restart>>,
      assessed: Awaited<ReturnType<Host["authoring"]["assess"]>>,
    ) => {
      if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
      await abandonProjectAuthoringAttemptV1(restored.host.authoring, assessed.candidate);
      await restored.history.close();
    };
    /** The diagnostic queries one checker work report issued. */
    const diagnosticQueries = (work: { readonly checks: readonly unknown[] } | undefined) =>
      (work?.checks ?? []).map(
        (row) => (row as { diagnosticQueriesStarted: number }).diagnosticQueriesStarted,
      );

    test("a restart starts no checker; the first edit adopts the head and checks only itself", async () => {
      const { counts, factory } = countingChecker();
      const restored = await restartWith(factory);
      expect(restored.rejected).toBe(0);
      expect(restored.work.get("installed-checker.backend-starts") ?? 0).toBe(0);
      expect(counts).toEqual({ creates: 0, opens: 0, adopts: 0 });

      const firstEdit = await countsDuring(async () => {
        const assessed = await restored.host.authoring.assess(
          await editOf(restored, 3),
          new AbortController().signal,
        );
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        const accepted = await restored.host.authoring.commit(
          assessed.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
        return assessed;
      });
      expect(firstEdit.work.get("installed-checker.backend-starts")).toBe(1);
      expect(counts).toEqual({ creates: 1, opens: 0, adopts: 1 });
      // The adoption queries no document; the edit's successor check queries its own closure.
      const firstChecker = firstEdit.value.work.preparation[0]?.installedChecker;
      expect(firstChecker?.startups).toHaveLength(1);
      expect(diagnosticQueries(firstChecker)).toEqual([0, 2]);
      expect(firstChecker?.settlements).toHaveLength(1);

      const secondEdit = await countsDuring(async () =>
        restored.host.authoring.assess(await editOf(restored, 4), new AbortController().signal),
      );
      expect(secondEdit.work.get("installed-checker.backend-starts") ?? 0).toBe(0);
      expect(
        secondEdit.value.kind === "ready" ? secondEdit.value.work.preparation[0] : undefined,
      ).toMatchObject({ installedChecker: { startups: [], checks: [expect.any(Object)] } });
      await releaseReady(restored, secondEdit.value);
    }, 180_000);

    test("an edit after the warm adoption has the verdict it has in a live session", async () => {
      // The same type error, edited onto the same head: once in the session that checked the head,
      // once after a restart whose checker adopted it.
      const typeError = async (acceptedHistory: NativeAcceptedProjectHistory, current: Host) => {
        const request = await successorRequest(acceptedHistory, current.acceptedSnapshot()!, 3);
        const [change] = request.change.changes;
        return Object.freeze({
          ...request,
          change: Object.freeze({
            ...request.change,
            changes: Object.freeze([
              Object.freeze({
                ...change,
                source: E.encode(
                  'export function helper(): number { return "three"; }\n' +
                    "export function Value(){ return <span>3</span>; }\n",
                ),
              }),
            ] as const),
          }),
        });
      };
      const acceptedHistory = history();
      const live = await host(acceptedHistory);
      await committed(live, opening());
      await successorOf(acceptedHistory, live, 2);
      await live.flushAnalysisSnapshot();
      const liveVerdict = await live.authoring.assess(
        await typeError(acceptedHistory, live),
        new AbortController().signal,
      );
      await acceptedHistory.close();

      const { counts, factory } = countingChecker();
      const restored = await restart(historyRoots.get(acceptedHistory)!, {
        checkerBackendFactory: factory,
      });
      const warm = await restored.host.openAcceptedChecker(new AbortController().signal);
      expect(warm).toMatchObject({ kind: "opened" });
      expect(diagnosticQueries(warm.work)).toEqual([0]);
      const restoredVerdict = await restored.host.authoring.assess(
        await typeError(restored.history, restored.host),
        new AbortController().signal,
      );
      expect(liveVerdict).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR" }],
      });
      expect(restoredVerdict.kind).toBe(liveVerdict.kind);
      expect("diagnostics" in restoredVerdict && restoredVerdict.diagnostics).toEqual(
        "diagnostics" in liveVerdict && liveVerdict.diagnostics,
      );
      expect(counts).toEqual({ creates: 1, opens: 0, adopts: 1 });
      await restored.history.close();
    }, 300_000);

    test("an edit during an open joins it and starts no second backend", async () => {
      let opening!: () => void;
      const opened = new Promise<void>((resolve) => {
        opening = resolve;
      });
      const { counts, factory } = countingChecker({
        adopt: async (backend, input, signal) => {
          opening();
          return backend.adopt(input, signal);
        },
      });
      const restored = await restartWith(factory);
      const open = restored.host.openAcceptedChecker(new AbortController().signal);
      // A second caller joins the open in flight.
      expect(restored.host.openAcceptedChecker(new AbortController().signal)).toBe(open);
      await opened;
      const assessed = await restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      expect(await open).toMatchObject({ kind: "opened" });
      expect(counts).toEqual({ creates: 1, opens: 0, adopts: 1 });
      expect(assessed.work.preparation[0]).toMatchObject({
        installedChecker: { startups: [], checks: [expect.any(Object)] },
      });
      // The open settled: nothing is left to do.
      expect(await restored.host.openAcceptedChecker(new AbortController().signal)).toMatchObject({
        kind: "none",
      });
      await releaseReady(restored, assessed);
    }, 180_000);

    test("a held open leaves the inputs, so the edit checks its candidate whole", async () => {
      const held = Object.freeze({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system" as const,
        message: "injected backend start failure",
        tsCode: 0,
        repair: Object.freeze({
          id: "fix-verdict-lane-config",
          params: Object.freeze({ tsCode: 0 }),
        }),
      }) as VerdictDiagnostic;
      const { counts, factory } = countingChecker({
        firstCreate: Object.freeze({
          kind: "held" as const,
          diagnostics: Object.freeze([held]),
          work: Object.freeze({}) as InstalledCheckerStartupWorkV1,
        }),
      });
      const restored = await restartWith(factory);
      expect(await restored.host.openAcceptedChecker(new AbortController().signal)).toMatchObject({
        kind: "held",
        diagnostics: [{ code: held.code }],
      });
      expect(counts.creates).toBe(1);
      const assessed = await restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      expect(counts).toEqual({ creates: 2, opens: 1, adopts: 0 });
      await releaseReady(restored, assessed);
    }, 180_000);

    test("a head the checker would now refuse is adopted, and the edit that fixes it lands", async () => {
      // The accepted head (value 2) no longer type-checks for a cause outside the project; the
      // fixing edit (value 3) does. The fake refuses exactly the checks whose program holds the head.
      const offending = "return 2;";
      const fixing = "return 3;";
      const refusal = Object.freeze({
        code: "KST_TYPE_ERROR",
        fault: "user" as const,
        message: "injected refusal of the accepted revision",
        tsCode: 2322,
        repair: Object.freeze({ id: "fix-type-error", params: Object.freeze({ tsCode: 2322 }) }),
      }) as unknown as VerdictDiagnostic;
      type Program = ReadonlyMap<string, string>;
      const programs = new WeakMap<object, Program>();
      const calls: { kind: "open" | "adopt" | "prepare"; offending: boolean; fixing: boolean }[] =
        [];
      const observe = (
        attempt: Awaited<ReturnType<CheckerBackend["open"]>>,
        program: Program,
        kind: "open" | "adopt" | "prepare",
      ) => {
        const sources = [...program.values()];
        const entry = {
          kind,
          offending: sources.some((text) => text.includes(offending)),
          fixing: sources.some((text) => text.includes(fixing)),
        };
        calls.push(entry);
        if (attempt.kind !== "checked") return attempt;
        programs.set(attempt.candidate, program);
        return kind !== "adopt" && entry.offending
          ? Object.freeze({
              ...attempt,
              verdict: Object.freeze({ ...attempt.verdict, ok: false, diagnostics: [refusal] }),
            })
          : attempt;
      };
      const opened = (input: Parameters<CheckerBackend["open"]>[0]): Program =>
        new Map(input.documents.map((document) => [document.path, document.source]));
      const { counts, factory } = countingChecker({
        open: async (backend, input, signal) =>
          observe(await backend.open(input, signal), opened(input), "open"),
        adopt: async (backend, input, signal) =>
          observe(await backend.adopt(input, signal), opened(input), "adopt"),
        prepare: async (backend, input, signal) => {
          const program = new Map(programs.get(input.basis));
          for (const change of input.changes) {
            if (change.kind === "deleted") program.delete(change.path);
            else program.set(change.path, change.source);
          }
          return observe(await backend.prepare(input, signal), program, "prepare");
        },
      });
      const restored = await restartWith(factory);
      // The background warm item adopts the head: no refusal, no diagnostics query.
      const warm = await restored.host.openAcceptedChecker(new AbortController().signal);
      expect(warm).toMatchObject({ kind: "opened" });
      expect(diagnosticQueries(warm.work)).toEqual([0]);

      // An upgrade still checks the head in full, and that check refuses it.
      const snapshot = restored.host.acceptedSnapshot()!;
      const loaded = await restored.history.loadAcceptedRevision({
        acceptedRevisionId: snapshot.accepted.acceptedRevisionId,
        acceptedRecordId: snapshot.accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const upgrade = await restored.host.authoring.assess(
        Object.freeze({
          kind: "project-upgrade" as const,
          snapshot,
          source: loaded.material.source,
          assets: loaded.material.assets,
          derivationContext: context(),
        }),
        new AbortController().signal,
      );
      expect(upgrade).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR", message: refusal.message }],
      });

      // The refused upgrade closed the checker; the fixing edit adopts the head again and its own
      // check covers its own content, which passes.
      const assessed = await restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
      const accepted = await restored.host.authoring.commit(
        assessed.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
      expect(calls).toEqual([
        { kind: "adopt", offending: true, fixing: false },
        { kind: "open", offending: true, fixing: false },
        { kind: "adopt", offending: true, fixing: false },
        { kind: "prepare", offending: false, fixing: true },
      ]);
      expect(counts).toEqual({ creates: 3, opens: 1, adopts: 2 });
      expect(restored.host.acceptedSnapshot()!.head.seq).toBeGreaterThan(snapshot.head.seq);
      await restored.history.close();
    }, 300_000);

    test("after a held adoption each edit checks its candidate whole, and the fixing edit lands", async () => {
      // The head (value 2) no longer adopts (drift), and a complete check of it refuses.
      const offending = "return 2;";
      const fixing = "return 3;";
      const drift = Object.freeze({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system" as const,
        message: "injected adoption drift",
        tsCode: 0,
        repair: Object.freeze({
          id: "fix-verdict-lane-config",
          params: Object.freeze({ tsCode: 0 }),
        }),
      }) as VerdictDiagnostic;
      const refusal = Object.freeze({
        code: "KST_TYPE_ERROR",
        fault: "user" as const,
        message: "injected refusal of the drifted head",
        tsCode: 2322,
        repair: Object.freeze({ id: "fix-type-error", params: Object.freeze({ tsCode: 2322 }) }),
      }) as unknown as VerdictDiagnostic;
      const calls: { kind: "open" | "adopt" | "prepare"; offending: boolean; fixing: boolean }[] =
        [];
      const program = (input: Parameters<CheckerBackend["open"]>[0]) =>
        input.documents.map((document) => document.source);
      const seen = (kind: "open" | "adopt" | "prepare", sources: readonly string[]) => {
        const entry = {
          kind,
          offending: sources.some((text) => text.includes(offending)),
          fixing: sources.some((text) => text.includes(fixing)),
        };
        calls.push(entry);
        return entry;
      };
      const { counts, factory } = countingChecker({
        adopt: async (backend, input, signal) => {
          const adopted = await backend.adopt(input, signal);
          return seen("adopt", program(input)).offending
            ? Object.freeze({ kind: "held" as const, diagnostics: [drift], work: adopted.work })
            : adopted;
        },
        open: async (backend, input, signal) => {
          const opened = await backend.open(input, signal);
          return seen("open", program(input)).offending && opened.kind === "checked"
            ? Object.freeze({
                ...opened,
                verdict: Object.freeze({ ...opened.verdict, ok: false, diagnostics: [refusal] }),
              })
            : opened;
        },
        prepare: async (backend, input, signal) => {
          seen(
            "prepare",
            input.changes.flatMap((change) => (change.kind === "deleted" ? [] : [change.source])),
          );
          return backend.prepare(input, signal);
        },
      });
      const restored = await restartWith(factory);
      expect(await restored.host.openAcceptedChecker(new AbortController().signal)).toMatchObject({
        kind: "held",
        diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", message: drift.message }],
      });

      // An edit that keeps a type error is refused on that error by the complete check.
      const typeError = await editOf(restored, 3);
      const [change] = typeError.change.changes;
      const refused = await restored.host.authoring.assess(
        Object.freeze({
          ...typeError,
          change: Object.freeze({
            ...typeError.change,
            changes: Object.freeze([
              Object.freeze({
                ...change,
                source: E.encode(
                  'export function helper(): number { return "three"; }\n' +
                    "export function Value(){ return <span>3</span>; }\n",
                ),
              }),
            ] as const),
          }),
        }),
        new AbortController().signal,
      );
      expect(refused).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TYPE_ERROR" }] });
      // The candidate's own type error, not the injected refusal of the drifted head.
      expect(JSON.stringify(refused)).not.toContain(refusal.message);

      const assessed = await restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
      const accepted = await restored.host.authoring.commit(
        assessed.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));

      // The committed edit is the checker's accepted proof: the next edit is an ordinary successor.
      const next = await restored.host.authoring.assess(
        await editOf(restored, 4),
        new AbortController().signal,
      );
      expect(next.work.preparation[0]).toMatchObject({
        installedChecker: { startups: [], checks: [expect.any(Object)] },
      });
      expect(calls).toEqual([
        { kind: "adopt", offending: true, fixing: false },
        { kind: "open", offending: false, fixing: false },
        { kind: "open", offending: false, fixing: true },
        { kind: "prepare", offending: false, fixing: false },
      ]);
      expect(counts).toEqual({ creates: 3, opens: 2, adopts: 1 });
      await releaseReady(restored, next);
    }, 300_000);

    test("after a held adoption the whole-candidate check keeps an untouched module's optimistic targets", async () => {
      // app/main.tsx maps an optimistic insert onto `read`'s rows, whose row type app/row.ts
      // declares. With the checker holding no accepted proof, a complete check must carry those
      // targets even for an edit that does not re-derive them.
      const tasks =
        'import { action, query } from "@solidjs/router";\n' +
        'import { withOptimism, createOptimisticView } from "karst/reactive-data";\n' +
        'import type { Row } from "./row";\n' +
        'async function save(title: string) { "use server"; return { id: title }; }\n' +
        'async function read(): Promise<Row[]> { "use server"; return []; }\n' +
        'const rows = query(read, "rows");\n' +
        'export const write = withOptimism(action(save, "save"), { updates: [{ query: rows, args: (_args) => [], predict: ([title]) => [{ op: "insert", row: { title, done: false }, resultKey: (result) => result.id }] }] });\n' +
        // The witness goes after each statement on its own line, so nothing may follow one.
        "export default function App() {\n" +
        '  return createOptimisticView(rows, () => [], { key: "id" });\n' +
        "}\n";
      const row = (title: string) =>
        `export type Row = { id: string; title: ${title}; done: boolean };\n`;
      const value = projectSource(1).files.find((file) => file.path === "app/value.tsx")!;
      const source = Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          Object.freeze({ path: "app/main.tsx", kind: "module" as const, bytes: E.encode(tasks) }),
          Object.freeze({
            path: "app/row.ts",
            kind: "module" as const,
            bytes: E.encode(row("string")),
          }),
          value,
        ]),
      });
      const acceptedHistory = history();
      const first = await host(acceptedHistory);
      await committed(
        first,
        Object.freeze({
          kind: "project-opening" as const,
          source,
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: context(),
        }),
      );
      await first.flushAnalysisSnapshot();
      await acceptedHistory.close();

      const mappingTargets: number[] = [];
      const { factory } = countingChecker({
        adopt: async (backend, input, adoptSignal) => {
          const adopted = await backend.adopt(input, adoptSignal);
          return Object.freeze({
            kind: "held" as const,
            diagnostics: [
              Object.freeze({
                code: "KST_TYPE_CHECKER_FAILED",
                fault: "system" as const,
                message: "injected adoption drift",
                tsCode: 0,
                repair: Object.freeze({
                  id: "fix-verdict-lane-config",
                  params: Object.freeze({ tsCode: 0 }),
                }),
              }) as VerdictDiagnostic,
            ],
            work: adopted.work,
          });
        },
        open: (backend, input, openSignal) => {
          const mapped = input.documents.find((document) => document.path === "app/main.tsx");
          mappingTargets.push(mapped?.optimisticTargets?.length ?? 0);
          return backend.open(input, openSignal);
        },
      });
      const restored = await restart(historyRoots.get(acceptedHistory)!, {
        checkerBackendFactory: factory,
      });
      expect(await restored.host.openAcceptedChecker(signal)).toMatchObject({ kind: "held" });
      // An edit to app/value.tsx re-derives no target of app/main.tsx: the whole-candidate check
      // takes both (view and mapping) from the head.
      const elsewhere = await restored.host.authoring.assess(await editOf(restored, 3), signal);
      if (elsewhere.kind !== "ready") throw new Error(JSON.stringify(elsewhere));
      await abandonProjectAuthoringAttemptV1(restored.host.authoring, elsewhere.candidate);
      expect(mappingTargets).toEqual([2]);

      const accepted = restored.history.accepted()!;
      const loaded = await restored.history.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const prior = loaded.material.source.files.find((file) => file.path === "app/row.ts")!;
      // The row's `title` becomes a number, which the predicted string `title` no longer fits.
      const refused = await restored.host.authoring.assess(
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis: restored.host.acceptedSnapshot()!,
            changes: Object.freeze([
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: prior.path,
                expectedContentHash: await sourceContentHash(prior.bytes),
                source: E.encode(row("number")),
              }),
            ] as const),
          }),
          derivationContext: context(),
        }),
        signal,
      );
      expect(mappingTargets).toEqual([2, 2]);
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
            repair: expect.objectContaining({
              params: expect.objectContaining({ path: "app/main.tsx", reason: "field-type" }),
            }),
          }),
        ]),
      });
      await restored.history.close();
    }, 300_000);

    test("an adopted head keeps an error drift put in an unchanged file; an edit elsewhere is admitted", async () => {
      // An installed declaration the derivation context does not bind changes between sessions:
      // solid-js (a copy in this file's checker root) stops exporting the `createSignal` that
      // app/main.tsx imports.
      const declaration = join(checkerRoot, "node_modules/solid-js/types/index.d.ts");
      const original = readFileSync(declaration, "utf8");
      const drifted = original.replace("createDeferred, createSignal, ", "createDeferred, ");
      expect(drifted).not.toMatch(/\bcreateSignal\b/u);
      const { root } = await acceptedWithSnapshot();
      // The installed file links the fixture's shared read-only template: replace this root's link.
      rmSync(declaration);
      writeFileSync(declaration, drifted);
      try {
        const { counts, factory } = countingChecker();
        const restored = await restart(root, { checkerBackendFactory: factory });
        const warm = await restored.host.openAcceptedChecker(new AbortController().signal);
        expect(warm).toMatchObject({ kind: "opened" });
        expect(diagnosticQueries(warm.work)).toEqual([0]);
        // The edit changes app/value.tsx only; its check does not reach app/main.tsx.
        const assessed = await restored.host.authoring.assess(
          await editOf(restored, 3),
          new AbortController().signal,
        );
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        await abandonProjectAuthoringAttemptV1(restored.host.authoring, assessed.candidate);

        // A complete check of the same head sees the error the adoption trusted away.
        const snapshot = restored.host.acceptedSnapshot()!;
        const loaded = await restored.history.loadAcceptedRevision({
          acceptedRevisionId: snapshot.accepted.acceptedRevisionId,
          acceptedRecordId: snapshot.accepted.acceptedRecordId,
        });
        if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
        const upgrade = await restored.host.authoring.assess(
          Object.freeze({
            kind: "project-upgrade" as const,
            snapshot,
            source: loaded.material.source,
            assets: loaded.material.assets,
            derivationContext: context(),
          }),
          new AbortController().signal,
        );
        expect(upgrade).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_TYPE_ERROR" }],
        });
        expect(counts).toEqual({ creates: 2, opens: 1, adopts: 1 });
        await restored.history.close();
      } finally {
        rmSync(declaration);
        writeFileSync(declaration, original);
      }
    }, 300_000);

    test("an abort during the open settles it, and the edit opens as cold", async () => {
      const controller = new AbortController();
      const { counts, factory } = countingChecker({
        adopt: async (backend, input, signal) => {
          controller.abort();
          return backend.adopt(input, signal);
        },
      });
      const restored = await restartWith(factory);
      expect(await restored.host.openAcceptedChecker(controller.signal)).toMatchObject({
        kind: "cancelled",
      });
      const assessed = await restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      expect(counts).toEqual({ creates: 2, opens: 0, adopts: 2 });
      await releaseReady(restored, assessed);
    }, 180_000);

    test("a settlement held after commit keeps nothing that opens the superseded revision", async () => {
      let publishes = 0;
      const { counts, factory } = countingChecker({
        candidateTypingsPublisher: Object.freeze({
          outputPath: "karst-env.d.ts",
          publish: async () => {
            publishes += 1;
            // The first edit's open publishes; its commit's settlement holds.
            if (publishes === 2) throw new Error("injected typings publication failure");
            return Object.freeze({ kind: "published" as const, outputPath: "karst-env.d.ts" });
          },
        }),
      });
      const restored = await restartWith(factory);
      const basis = restored.host.acceptedSnapshot()!;
      const assessed = await restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
      await restored.host.authoring.commit(
        assessed.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      expect(publishes).toBe(2);
      expect(restored.host.acceptedSnapshot()?.head.seq).toBeGreaterThan(basis.head.seq);
      const before = { ...counts };
      expect(await restored.host.openAcceptedChecker(new AbortController().signal)).toMatchObject({
        kind: "none",
      });
      expect(counts).toEqual(before);
      expect(publishes).toBe(2);
      await restored.history.close();
    }, 180_000);

    /** A checker whose first open stays in flight until released. */
    const heldOpenChecker = () => {
      let opening!: () => void;
      let release!: () => void;
      const opened = new Promise<void>((resolve) => {
        opening = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        opened,
        release,
        ...countingChecker({
          adopt: async (backend, input, signal) => {
            opening();
            const result = await backend.adopt(input, signal);
            await released;
            return result;
          },
        }),
      };
    };

    test("an aborted caller stops waiting for an open, which keeps its own lifetime", async () => {
      const { opened, release, counts, factory } = heldOpenChecker();
      const restored = await restartWith(factory);
      const open = restored.host.openAcceptedChecker(new AbortController().signal);
      await opened;
      const edit = new AbortController();
      const assessing = restored.host.authoring.assess(await editOf(restored, 3), edit.signal);
      const recovery = new AbortController();
      const recovering = restored.host.recovery.recoverAccepted(
        Object.freeze({
          snapshot: restored.host.acceptedSnapshot()!,
          derivationContext: context(),
          reason: "installed-checker-state-missing" as const,
        }),
        recovery.signal,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      edit.abort();
      recovery.abort();
      expect((await assessing).kind).toBe("cancelled");
      expect((await recovering).outcome.kind).toBe("cancelled");
      let settled = false;
      void open.then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      release();
      expect(await open).toMatchObject({ kind: "opened" });
      expect(counts).toEqual({ creates: 1, opens: 0, adopts: 1 });
      await restored.history.close();
    }, 180_000);

    test("an abort in the middle of the open cancels it, and an edit waiting for it opens again", async () => {
      const controller = new AbortController();
      let adopting!: () => void;
      const adopt = new Promise<void>((resolve) => {
        adopting = resolve;
      });
      const { counts, factory } = countingChecker({
        adopt: (backend, input, signal) => {
          if (counts.adopts > 1) return backend.adopt(input, signal);
          adopting();
          return new Promise((resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason));
          });
        },
      });
      const restored = await restartWith(factory);
      const open = restored.host.openAcceptedChecker(controller.signal);
      await adopt;
      const assessing = restored.host.authoring.assess(
        await editOf(restored, 3),
        new AbortController().signal,
      );
      controller.abort();
      expect(await open).toMatchObject({ kind: "cancelled" });
      const assessed = await assessing;
      expect(assessed.kind).toBe("ready");
      expect(counts).toEqual({ creates: 2, opens: 0, adopts: 2 });
      await releaseReady(restored, assessed);
    }, 180_000);

    test("a dependency change waits for an open; reads and edits do not", async () => {
      const { opened, release, factory } = heldOpenChecker();
      const restored = await restartWith(factory);
      const gate = createProjectAuthoringMutationGateV1(restored.host);
      const open = gate.host.openAcceptedChecker(new AbortController().signal);
      await opened;
      let changed = false;
      const change = gate.exclusive(async () => {
        changed = true;
      });
      expect(gate.host.acceptedSnapshot()).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(changed).toBe(false);
      release();
      expect(await open).toMatchObject({ kind: "opened" });
      await change;
      expect(changed).toBe(true);
      await restored.history.close();
    }, 180_000);
  });

  test("restores island closure facts, and recovers cold when a stored fact refuses the island", async () => {
    const ssr = ssrContext();
    const clientEcosystemBuilder = await claimEcosystemBuilder(undefined, undefined, {
      name: "island-restore",
      specifiers: [],
    });
    const acceptedHistory = history();
    const first = await host(acceptedHistory, clientEcosystemBuilder);
    // A server-rendered page with two interactive islands in two files. Their canonical path order
    // (badge, counter) differs from their client partition order; the island link takes path order.
    const source = projectSource(1);
    await committed(
      first,
      Object.freeze({
        ...opening(),
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            Object.freeze({
              path: "app/badge.tsx",
              kind: "module" as const,
              bytes: E.encode(
                'import { createSignal } from "solid-js";\n' +
                  "export function Badge(){ const [on, setOn] = createSignal(false); " +
                  'return <b onClick={() => setOn(!on())}>{on() ? "on" : "off"}</b>; }\n',
              ),
            }),
            Object.freeze({
              path: "app/counter.tsx",
              kind: "module" as const,
              bytes: E.encode(
                'import { createSignal } from "solid-js";\n' +
                  "export function Counter(){ const [n, setN] = createSignal(1); " +
                  "return <button onClick={() => setN(n() + 1)}>{n()}</button>; }\n",
              ),
            }),
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                'import { Badge } from "./badge";\nimport { Counter } from "./counter";\n' +
                  'import { Value } from "./value";\n' +
                  "export default function App(){ return <main><Value/><Counter/><Badge/></main>; }\n",
              ),
            }),
            source.files[1]!,
          ]),
        }),
        derivationContext: ssr,
      }),
    );
    const successor = await successorOf(acceptedHistory, first, 2, ssr);
    await first.flushAnalysisSnapshot();
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    await acceptedHistory.close();
    const { snapshot } = loaded;
    const root = historyRoots.get(acceptedHistory)!;
    const coldRoot = copyOf(root);
    const poisonRoot = copyOf(root);
    const foreignRoot = copyOf(root);
    const scanRoot = copyOf(root);
    const count = (run: { work: ReadonlyMap<string, number> }, name: string) =>
      run.work.get(`client-executor.${name}`) ?? 0;

    // The island's closure facts come back with its compile outputs: the closure walk parses no
    // chunk or declaration. The server artifact names the island module by its content hash, so
    // its import check is skipped; the hash counts as checked once recovery accepts the attempt,
    // and a successor that keeps the island module reuses it as after a cold restart.
    const restored = await restart(root, { derivationContext: ssr, clientEcosystemBuilder });
    const restoredEdit = await countsDuring(() =>
      successorOf(restored.history, restored.host, 3, ssr),
    );
    const cold = await restart(coldRoot, {
      withoutSnapshot: true,
      derivationContext: ssr,
      clientEcosystemBuilder,
    });
    const coldEdit = await countsDuring(() => successorOf(cold.history, cold.host, 3, ssr));
    expect(restored.rejected).toBe(0);
    expect(restored.compileJobs).toBe(0);
    const artifactWork = (name: string, run: { work: ReadonlyMap<string, number> }) =>
      run.work.get(`server-host.${name}`) ?? 0;
    // The restored server artifact reproduces the accepted id, so it skips the one admission a
    // cold restart runs; the edit's new artifact admits as after a cold restart.
    expect(artifactWork("admit-preview-artifact", cold)).toBe(1);
    expect(artifactWork("admit-preview-artifact", restored)).toBe(0);
    expect(artifactWork("admit-preview-artifact", restoredEdit)).toBe(
      artifactWork("admit-preview-artifact", coldEdit),
    );
    // Skipping admission moves no decode: the sum across restart and first edit holds.
    expect(
      artifactWork("artifact-codec-decode", restored) +
        artifactWork("artifact-codec-decode", restoredEdit),
    ).toBe(
      artifactWork("artifact-codec-decode", cold) + artifactWork("artifact-codec-decode", coldEdit),
    );
    expect(count(cold, "ui-closure-parse.parsed")).toBeGreaterThan(0);
    expect(count(restored, "ui-closure-parse.parsed")).toBe(0);
    expect(count(restored, "ui-closure-parse.restored")).toBe(
      count(cold, "ui-closure-parse.parsed"),
    );
    // Only the UI plan composes the island: cold checks it once, the guarded attempt skips it.
    expect(count(cold, "ui-projection-check.checked")).toBe(1);
    expect(count(cold, "ui-projection-check.reused")).toBe(0);
    expect(count(restored, "ui-projection-check.checked")).toBe(0);
    expect(count(restored, "ui-projection-check.skipped")).toBe(1);
    const projectionWork = (work: ReadonlyMap<string, number>) =>
      Object.fromEntries(
        [...work].filter(([name]) => name.startsWith("client-executor.ui-projection-check.")),
      );
    expect(projectionWork(restoredEdit.work)).toEqual({
      "client-executor.ui-projection-check.reused": 1,
    });
    expect(projectionWork(coldEdit.work)).toEqual(projectionWork(restoredEdit.work));
    // The island link reads the stored scans and checks, so restart issues no chunk scan or
    // merged-module check job; cold, the island and SSR owner links scan. The island link's jobs
    // are those of the island's DOM code, which delegates its click event (no SSR code does). The
    // accepted attempt's island scans and layout reach the process caches, so the first edit
    // issues the island jobs it issues after a cold restart.
    const islandJobs = (codes: readonly string[]) =>
      codes.filter((code) => code.includes("_$delegateEvents")).length;
    expect(islandJobs(cold.scanCodes)).toBeGreaterThan(0);
    expect(restored.chunkScanJobs).toBe(0);
    expect(restored.checkJobs).toBe(0);
    expect(count(restored, "ui-island-link.restored")).toBe(1);
    expect(count(cold, "ui-island-link.restored")).toBe(0);
    expect(islandJobs(restoredEdit.scanCodes)).toBe(islandJobs(coldEdit.scanCodes));
    // The restored compile outputs and SSR owner link scans enter the process stores on
    // acceptance as well, so the first edit issues exactly the jobs it issues after a cold restart.
    expect(coldEdit.work.get("client-executor.compile-jobs.reused")).toBeGreaterThan(0);
    expect(restoredEdit.jobs).toEqual(coldEdit.jobs);
    expect(restoredEdit.work.get("client-executor.compile-jobs.issued")).toBe(
      coldEdit.work.get("client-executor.compile-jobs.issued"),
    );
    const fromRestored = restoredEdit.value;
    const fromCold = coldEdit.value;
    expect(fromRestored.accepted).toEqual(fromCold.accepted);
    await restored.history.close();
    await cold.history.close();

    // A wrong stored fact (the island reads the server-owned App) refuses the island projection,
    // so recovery rejects the restore and composes cold.
    let altered = false;
    const clientCompileUnits = snapshot.clientCompileUnits.map((bytes) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as unknown[][];
      for (const row of rows) {
        const facts = row[2];
        if (altered || row.length !== 3 || !Array.isArray(facts)) continue;
        const refs = facts.indexOf("slotRefs");
        if (refs < 0) continue;
        (facts[refs + 1] as unknown[]).push("app/main.tsx#App");
        altered = true;
      }
      return E.encode(JSON.stringify(rows));
    });
    expect(altered).toBe(true);
    await rewrite(poisonRoot, { ...snapshot, clientCompileUnits });
    const poisoned = await restart(poisonRoot, { derivationContext: ssr, clientEcosystemBuilder });
    expect(poisoned.rejected).toBe(1);
    expect(poisoned.compileJobs).toBe(cold.compileJobs);
    expect(count(poisoned, "ui-closure-parse.parsed")).toBe(count(cold, "ui-closure-parse.parsed"));
    expect((await successorOf(poisoned.history, poisoned.host, 3, ssr)).accepted).toEqual(
      fromCold.accepted,
    );
    await poisoned.history.close();

    // A stored source fact that names a library the island does not import selects another
    // ecosystem: recovery rejects the restore and composes cold.
    let added = false;
    const foreignUnits = snapshot.clientCompileUnits.map((bytes) => {
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as unknown[][];
      for (const row of rows) {
        const facts = row[2];
        if (row.length !== 3 || !Array.isArray(facts)) continue;
        const at = facts.indexOf("source");
        if (at < 0) continue;
        const source = facts[at + 1] as unknown[];
        if (added) continue;
        (source[source.indexOf("foreignSpecifiers") + 1] as unknown[]).push("nanoid");
        added = true;
      }
      return E.encode(JSON.stringify(rows));
    });
    expect(added).toBe(true);
    await rewrite(foreignRoot, { ...snapshot, clientCompileUnits: foreignUnits });
    const foreign = await restart(foreignRoot, { derivationContext: ssr, clientEcosystemBuilder });
    expect(foreign.rejected).toBe(1);
    // The rejected attempt marked nothing checked: the cold retry checks the island module.
    expect(count(foreign, "ui-projection-check.checked")).toBe(1);
    expect((await successorOf(foreign.history, foreign.host, 3, ssr)).accepted).toEqual(
      fromCold.accepted,
    );
    await foreign.history.close();

    // A wrong stored island link scan (the island link's unit is the last compile unit): its
    // identifier scans claim the island's code already names `_$registerClientModule`, so the link
    // picks `_$registerClientModule2` and produces a well-formed, different island module. Its
    // check job (not stored) passes. The UI artifact names that module by hash and the server
    // artifact names the UI artifact, so the attempt completes its server artifact and the server
    // id comparison, the only check left, rejects the restore; recovery links the island cold.
    const islandUnit = snapshot.clientCompileUnits.at(-1)!;
    const scanRows = JSON.parse(new TextDecoder().decode(islandUnit)) as [
      string,
      string,
      unknown,
    ][];
    expect(scanRows.length).toBeGreaterThan(0);
    expect(scanRows.every(([tag]) => tag === "scan-v1")).toBe(true);
    let named = 0;
    const wrongRows = scanRows.map(([tag, key, value]) => {
      // An identifier scan is the only scan whose output is a set.
      if (!Array.isArray(value) || !String(value[0]).startsWith("s")) return [tag, key, value];
      named += 1;
      return [tag, key, [...value, "_$registerClientModule"]];
    });
    expect(named).toBeGreaterThan(0);
    await rewrite(scanRoot, {
      ...snapshot,
      clientCompileUnits: [
        ...snapshot.clientCompileUnits.slice(0, -1),
        E.encode(JSON.stringify(wrongRows)),
      ],
    });
    const wrongScan = await restart(scanRoot, { derivationContext: ssr, clientEcosystemBuilder });
    expect(wrongScan.rejected).toBe(1);
    expect(count(wrongScan, "ui-island-link.restored")).toBe(1);
    expect(wrongScan.failedJobs).toBe(0);
    // The attempt hashed a server artifact before the cold retry hashed the accepted one.
    const serverIds = (run: { work: ReadonlyMap<string, number> }) =>
      run.work.get("service.server-claim-owner-hash") ?? 0;
    expect(serverIds(wrongScan)).toBe(serverIds(cold) + 1);
    // Its artifact differs from the accepted one, so it admits; the cold retry admits again.
    expect(artifactWork("admit-preview-artifact", wrongScan)).toBe(2);
    // The attempt checked the other island module, jobs the snapshot lacks (as many as cold
    // checks the island module); the cold retry scans and checks the island again.
    const moduleChecks = (codes: readonly string[], register: string) =>
      codes.filter((code) => code.includes(`${register}(`) && code.includes("_$delegateEvents"))
        .length;
    const coldChecks = moduleChecks(cold.scanCodes, "_$registerClientModule");
    expect(coldChecks).toBeGreaterThan(0);
    expect(moduleChecks(wrongScan.scanCodes, "_$registerClientModule2")).toBe(coldChecks);
    expect(islandJobs(wrongScan.scanCodes)).toBe(islandJobs(cold.scanCodes) + coldChecks);
    const wrongScanEdit = await countsDuring(() =>
      successorOf(wrongScan.history, wrongScan.host, 3, ssr),
    );
    expect(islandJobs(wrongScanEdit.scanCodes)).toBe(islandJobs(coldEdit.scanCodes));
    // The rejected attempt promoted nothing: the retry compiled every declaration, and the first
    // edit issues what it issues after a cold restart.
    expect(wrongScan.compileJobs).toBe(cold.compileJobs);
    expect(wrongScanEdit.jobs).toEqual(coldEdit.jobs);
    expect(wrongScanEdit.value.accepted).toEqual(fromCold.accepted);
    await wrongScan.history.close();
  }, 300_000);

  test("restores server module emissions, and recovers cold when a restored emission changes the server artifact", async () => {
    // A server function module importing a module the edits change and one they do not: the graph
    // emits all three.
    const acceptedHistory = history();
    const first = await host(acceptedHistory);
    const source = projectSource(1);
    await committed(
      first,
      Object.freeze({
        ...opening(),
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                'import { persist } from "./server";\n' +
                  'import { Value } from "./value";\n' +
                  'export default function App(){ return <main onClick={() => void persist("x")}><Value/></main>; }\n',
              ),
            }),
            source.files[1]!,
            Object.freeze({
              path: "app/server.ts",
              kind: "module" as const,
              bytes: E.encode(
                'import { format } from "./format";\n' +
                  'import { helper } from "./value";\n' +
                  'export async function persist(title: string): Promise<string> { "use server"; return format(`${title}${helper()}`); }\n',
              ),
            }),
            Object.freeze({
              path: "app/format.ts",
              kind: "module" as const,
              bytes: E.encode(
                'import { helper } from "./value";\n' +
                  "export function format(text: string): string { return `${text.trim()}${helper() * 0}`; }\n",
              ),
            }),
          ]),
        }),
      }),
    );
    const successor = await successorOf(acceptedHistory, first, 2);
    await first.flushAnalysisSnapshot();
    const loaded = await acceptedHistory.loadAnalysisSnapshot(successor.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    await acceptedHistory.close();
    const { snapshot } = loaded;
    const units = snapshot.serverEmissionUnits.length;
    expect(units).toBe(3);
    const root = historyRoots.get(acceptedHistory)!;
    const coldRoot = copyOf(root);
    const poisonRoot = copyOf(root);
    const malformedRoot = copyOf(root);
    /** The server emission counters of `run`, a warm edit. */
    const emissionsOf = async (run: () => Promise<unknown>) => {
      const counts = new Map<string, number>();
      const work = globalThis as { __karstWorkSinkV1?: unknown };
      work.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name.startsWith("service.server-emission.modules."))
            counts.set(name, (counts.get(name) ?? 0) + amount);
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        await run();
      } finally {
        delete work.__karstWorkSinkV1;
      }
      return Object.fromEntries(counts);
    };

    // Every emitted module restores; warm edits reuse the restored emissions as a cold restart
    // reuses the ones it emitted.
    const restored = await restart(root);
    const cold = await restart(coldRoot, { withoutSnapshot: true });
    expect(restored.rejected).toBe(0);
    expect(restored.serverEmissions).toEqual({ cold: 0, restored: units });
    expect(cold.serverEmissions).toEqual({ cold: units, restored: 0 });
    // A new module imported by the server function module changes the project's paths but no
    // other module's resolutions: the restored emissions of the others are reused.
    const created = async (current: Host, history: NativeAcceptedProjectHistory) => {
      const basis = current.acceptedSnapshot();
      if (basis === null) throw new Error("accepted snapshot unavailable");
      const accepted = history.accepted();
      if (accepted === null) throw new Error("accepted revision required");
      const loaded = await history.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const server = loaded.material.source.files.find((file) => file.path === "app/server.ts")!;
      return committed(
        current,
        Object.freeze({
          kind: "project-source" as const,
          change: Object.freeze({
            kind: "source-change" as const,
            version: 1 as const,
            basis,
            changes: Object.freeze([
              Object.freeze({
                operation: "create-source-unit" as const,
                path: "app/extra.ts",
                source: E.encode('export const extra = "!";\n'),
              }),
              Object.freeze({
                operation: "replace-source-unit" as const,
                path: server.path,
                expectedContentHash: await sourceContentHash(server.bytes),
                source: E.encode(
                  'import { extra } from "./extra";\n' +
                    `${new TextDecoder().decode(server.bytes)}export const marked = extra;\n`,
                ),
              }),
            ] as const),
          }),
          derivationContext: context(),
        }),
      );
    };
    let createdRestored!: Awaited<ReturnType<typeof created>>;
    let createdCold!: Awaited<ReturnType<typeof created>>;
    const createdWork = await emissionsOf(async () => {
      createdRestored = await created(restored.host, restored.history);
    });
    expect(
      await emissionsOf(async () => {
        createdCold = await created(cold.host, cold.history);
      }),
    ).toEqual(createdWork);
    // `app/format.ts` and `app/value.tsx` reuse their restored emissions (`format.ts` with its
    // stored resolution of "./value"); `app/server.ts` changed and `app/extra.ts` is new.
    expect(createdWork).toEqual({
      "service.server-emission.modules.reused": 2,
      "service.server-emission.modules.rederived": 1,
      "service.server-emission.modules.cold": 1,
    });
    expect(createdRestored.accepted).toEqual(createdCold.accepted);
    let fromRestored!: Awaited<ReturnType<typeof successorOf>>;
    let fromCold!: Awaited<ReturnType<typeof successorOf>>;
    const restoredWork = await emissionsOf(async () => {
      fromRestored = await successorOf(restored.history, restored.host, 3);
    });
    const coldWork = await emissionsOf(async () => {
      fromCold = await successorOf(cold.history, cold.host, 3);
    });
    expect(restoredWork).toEqual({
      "service.server-emission.modules.reused": 2,
      "service.server-emission.modules.rederived": 2,
    });
    expect(coldWork).toEqual(restoredWork);
    expect(fromRestored.accepted).toEqual(fromCold.accepted);
    await restored.history.close();
    await cold.history.close();

    // A changed stored emission links another server artifact: recovery rejects the restore and
    // emits every module cold.
    const [changed, ...rest] = snapshot.serverEmissionUnits;
    const row = JSON.parse(new TextDecoder().decode(changed)) as unknown[];
    row[2] = `${String(row[2])}export const restorePoison = 1;\n`;
    await rewrite(poisonRoot, {
      ...snapshot,
      serverEmissionUnits: [E.encode(JSON.stringify(row)), ...rest],
    });
    const poisoned = await restart(poisonRoot);
    expect(poisoned.rejected).toBe(1);
    expect(poisoned.serverEmissions).toEqual({ cold: units, restored: units });
    await created(poisoned.host, poisoned.history);
    expect((await successorOf(poisoned.history, poisoned.host, 3)).accepted).toEqual(
      fromCold.accepted,
    );
    await poisoned.history.close();

    // A stored unit that does not decode is rejected before recovery: every module is emitted
    // cold and the other snapshot families still restore.
    await rewrite(malformedRoot, {
      ...snapshot,
      serverEmissionUnits: [E.encode('["server-module-emission/2"]'), ...rest],
    });
    const malformed = await restart(malformedRoot);
    expect(malformed.rejected).toBe(1);
    expect(malformed.serverEmissions).toEqual({ cold: units, restored: 0 });
    expect(malformed.compileJobs).toBe(0);
    await malformed.history.close();
  }, 300_000);

  test("writes the snapshot once acceptances have been quiet", async () => {
    const acceptedHistory = history();
    const current = await host(acceptedHistory);
    const accepted = await committed(current, opening());
    await vi.waitFor(
      async () => {
        expect((await acceptedHistory.loadAnalysisSnapshot(accepted.accepted)).kind).toBe("loaded");
      },
      { timeout: 10_000, interval: 250 },
    );
    const frameOf = async () => {
      const loaded = await acceptedHistory.loadAnalysisSnapshot(accepted.accepted);
      if (loaded.kind !== "loaded") throw new Error(loaded.kind);
      return loaded.snapshot.serverAnalysisFrame;
    };
    // The flush after every edit leaves out the server-analysis frame; a requested flush adds it.
    expect(await frameOf()).toBeUndefined();
    await current.flushAnalysisSnapshot();
    expect(await frameOf()).toBeDefined();
    await acceptedHistory.close();
  }, 120_000);
});
