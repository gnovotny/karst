import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import { emitProjectDialectDts, printProject } from "@karst/nf-transform";
import { asReleaseImageId } from "@karst/atlas";
import { issuedServerRecordOf } from "@karst/app-host/publication";
import {
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  projectInstalledCheckerAuthorityComponentV1,
  SolidCatalogSurface,
  type NativeAcceptedProjectHistory,
  type ProjectInstalledCheckerBackendFactoryV1,
} from "@karst/authoring/project-session";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
} from "@karst/ts-checker";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "@karst/style-engine/cold-style-runtime";
import {
  ecosystemCandidateIdentityOf,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import type { ResolvedDerivationContextV1 } from "../../authoring/src/project-revision-values.js";

import {
  createProjectAuthoringHostV2,
  ownIssuedInterpretedDeliveryArtifactV2,
  type FinalProjectPublicationBuilderV2,
} from "../src/project-authoring-host.js";
import {
  createFinalAuthoringInvocationEngineV1,
  type FinalAuthoringInvocationEngineV1,
} from "../src/project-authoring-invocation.js";
import { createProjectReprint, reprintInChunksV1 } from "../src/project-reprint.js";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import type { ProgramSourceFile } from "@karst/authoring-surface/program-id";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import { createProgramPromotion, type ProgramPromotionPorts } from "../src/program-promotion.js";
import { createProgramService } from "../src/program-service.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import { createFsEcosystemMaterialStore } from "../src/ecosystem-material.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testCheckerInputs,
} from "./project-dependencies-fixture.js";

// Planning must not parse; the later gate's native-fact parse is a positive spy control.
const REPRINT_PARSE_CALLS = vi.hoisted(() => ({ active: false, calls: [] as string[] }));
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import("@typescript/typescript6") }>();
  const compiler = new Proxy(actual.default, {
    get(target, property, receiver) {
      if (
        property === "createSourceFile" ||
        property === "createScanner" ||
        property === "preProcessFile"
      ) {
        const method = Reflect.get(target, property, receiver);
        return (...args: unknown[]) => {
          if (REPRINT_PARSE_CALLS.active) REPRINT_PARSE_CALLS.calls.push(property);
          return Reflect.apply(method, target, args);
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return { ...actual, default: compiler };
});

/** Flip after opening to assess the next submission confirmation-required instead of allow. */
const POLICY = { confirm: false };
const E = new TextEncoder();
const D = new TextDecoder();
const TEST_SERVING_PROJECTION = Object.freeze({ topicNames: Object.freeze([]) });
const roots: string[] = [];
const checkerBackends = new Set<InstalledCheckerVerdictBackendV1>();
let checkerRoot = "";
let checkerFactory: ProjectInstalledCheckerBackendFactoryV1;

beforeAll(async () => {
  checkerRoot = mkdtempSync(join(tmpdir(), "karst-project-reprint-checker-"));
  await installTestReleasePackages(checkerRoot);
  const acquired = installedTypeCheckerAuthority(
    ...testCheckerInputs(await installTestDependencies(checkerRoot)),
    installedCheckerProjectDialectV1(emitProjectDialectDts(TEST_SERVING_PROJECTION)),
    "tsrs",
  );
  checkerFactory = Object.freeze({
    authorityId: acquired.authorityId,
    servingProjection: TEST_SERVING_PROJECTION,
    acquisitionWork: acquired.work,
    async create() {
      const attempt = await createInstalledCheckerVerdictBackendV1(acquired.authority);
      if (attempt.kind === "ready") checkerBackends.add(attempt.backend);
      return attempt;
    },
  });
}, 180_000);

afterEach(async () => {
  POLICY.confirm = false;
  await Promise.all([...checkerBackends].map((backend) => backend.close()));
  checkerBackends.clear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
  if (checkerRoot.length > 0) rmSync(checkerRoot, { recursive: true, force: true });
});

function context(): ResolvedDerivationContextV1 {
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
          name: `${kind}-project-reprint`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
        }),
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: Object.freeze([
        Object.freeze({
          revision: 1 as const,
          name: "parser-compiler-project-reprint",
          version: "v1",
          bytes: E.encode("parser-compiler:1"),
        }),
        projectInstalledCheckerAuthorityComponentV1(checkerFactory.authorityId),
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

function artifact(label: string) {
  const bytes = E.encode(label);
  return Object.freeze({ id: hashCanonicalId("b3:", bytes), bytes });
}

const publication: FinalProjectPublicationBuilderV2 = Object.freeze({
  async build(input: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]) {
    const browserShellRuntime = artifact("project-reprint-browser-shell");
    const servingContract = artifact("project-reprint-serving-contract");
    // Interpreted records and units travel with the publication, as the delivery materializer
    // ships them; the host checks the intent names exactly the prepared records.
    const client = input.clientPublication.interpreted?.prepared;
    const server =
      input.serverRecordId === undefined ? undefined : issuedServerRecordOf(input.serverRecordId);
    if (input.serverRecordId !== undefined && server === undefined)
      throw new Error("server NF record was not issued");
    const interpretedData = [
      ...(client === undefined
        ? []
        : [
            { id: client.id, bytes: client.recordBytes },
            ...[...client.recordParts].map(([id, bytes]) => ({ id, bytes })),
            ...[...client.units.values()].map((unit) => ({ id: unit.id, bytes: unit.bytes })),
          ]),
      ...(server === undefined
        ? []
        : [
            { id: server.id, bytes: server.recordBytes },
            ...[...server.recordParts].map(([id, bytes]) => ({ id, bytes })),
            ...[...server.units].map(([id, bytes]) => ({ id, bytes })),
          ]),
    ].map((entry) => ownIssuedInterpretedDeliveryArtifactV2(entry.id, entry.bytes));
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
        ...(input.prepared.ecosystem === undefined ? {} : { ecosystem: input.prepared.ecosystem }),
        ...(input.style === null
          ? {}
          : {
              style: Object.freeze({
                acceptedStyleStateId: input.style.binding.acceptedStyleStateId,
                styleArtifactId: input.style.binding.artifactId,
              }),
            }),
        ...(client === undefined && server === undefined
          ? {}
          : {
              interpreted: Object.freeze({
                clientRecordId: (client?.id ?? null) as `b3:${string}` | null,
                serverRecordId: (server?.id ?? null) as `b3:${string}` | null,
                unitIds: Object.freeze(
                  [
                    ...new Set(
                      [...(client?.units.values() ?? [])]
                        .map((unit) => unit.id)
                        .concat([...(server?.units.keys() ?? [])]),
                    ),
                  ].sort() as `b3:${string}`[],
                ),
                partIds: Object.freeze(
                  [
                    ...new Set([
                      ...(client?.recordParts.keys() ?? []),
                      ...(server?.recordParts.keys() ?? []),
                    ]),
                  ].sort(),
                ),
              }),
            }),
        browserShellRuntimeId: browserShellRuntime.id,
        servingContractId: servingContract.id,
      }),
      artifacts: Object.freeze([
        input.serverArtifact,
        ...input.ecosystemArtifacts,
        browserShellRuntime,
        servingContract,
        ...interpretedData,
      ]),
    });
  },
});

/** Acceptance requires each ecosystem candidate to be persisted first. */
async function persistedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const directory = mkdtempSync(join(tmpdir(), "karst-project-reprint-ecosystem-"));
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
      const material = await store.putCandidate({
        installedGraphIdentity,
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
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

async function host(history: NativeAcceptedProjectHistory, autoRepair: boolean) {
  const solidCatalog = SolidCatalogSurface.open();
  return createProjectAuthoringHostV2({
    session: createProjectAuthoringSessionFifo(),
    autoRepair,
    history,
    authorities: Object.freeze({
      tenantId: "project-reprint",
      clientEcosystemBuilder: await persistedEcosystemBuilder(),
      solidCatalog,
      createCheckerBackend: checkerFactory,
    }),
    producers: Object.freeze({
      projectId: "project-reprint",
      activationId: hashCanonicalId("b3:", E.encode("project-reprint-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "app/main.tsx",
      clientPorts: Object.freeze({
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
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    }),
    policy: Object.freeze({
      revision: 1 as const,
      gateRuleEpoch: "project-reprint-policy/1",
      policyContextId: hashCanonicalId("b3:", E.encode("project-reprint-policy")),
      evaluate: () =>
        POLICY.confirm
          ? Object.freeze({
              outcome: "confirmation-required" as const,
              reasons: Object.freeze(["removes-authored-objects"]) as unknown as readonly [
                string,
                ...string[],
              ],
            })
          : Object.freeze({ outcome: "allow" as const }),
    }),
    delivery: Object.freeze({
      workspacePrecondition: () => Object.freeze({ kind: "absent" as const }),
      publication,
    }),
  });
}

function history(): NativeAcceptedProjectHistory {
  const root = mkdtempSync(join(tmpdir(), "karst-project-reprint-"));
  roots.push(root);
  return createFileAcceptedProjectHistory(root, {
    sessionId: "project-reprint",
    walEpoch: "project-reprint-epoch",
    mode: "serving",
  }).history;
}

type Files = Readonly<Record<string, string>>;

interface OpenOptions {
  /** Whether any served source-target draft is dirty; restore and reprint refuse while it is. */
  readonly dirtySourceDrafts?: () => Promise<boolean>;
}

/** One-shot crash points: each throws once, at its boundary, when armed. */
interface Crashes {
  /** The history COMMIT throws before it starts: nothing is stored. */
  beforeCommit?: boolean;
  /** The history COMMIT lands, then reports its outcome unknown (KST_HISTORY_WRITE_OUTCOME_UNKNOWN). */
  afterCommitReported?: boolean;
  /** The process ends right after the commit returned (`afterAuthoringCommit` throws). */
  afterCommit?: boolean;
}

/**
 * Accept `files` as the opening revision and bind reprint to one real invocation engine over a
 * file history. `restart()` replaces the engine with a fresh one over the same history and host,
 * as a restarted process holds no in-memory answers.
 */
async function open(files: Files, autoRepair: boolean, options: OpenOptions = {}) {
  const acceptedHistory = history();
  const crashes: Crashes = {};
  /** The accepted record ids the delivery port was asked to deliver, in order. */
  const delivered: string[] = [];
  const once = (name: keyof Crashes) => {
    if (crashes[name] !== true) return false;
    crashes[name] = false;
    return true;
  };
  // The host commits through this view, so a crash point can sit around the history COMMIT.
  const hooked = new Proxy(acceptedHistory, {
    get(target, property) {
      if (property === "commit")
        return async (...args: Parameters<NativeAcceptedProjectHistory["commit"]>) => {
          if (once("beforeCommit")) throw new Error("the process ended before COMMIT");
          const result = await target.commit(...args);
          if (once("afterCommitReported"))
            return {
              kind: "held",
              diagnostics: [
                {
                  code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
                  fault: "system",
                  message: "the COMMIT outcome is unknown",
                },
              ],
              work: result.work,
            } as never;
          return result;
        };
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const current = await host(hooked, autoRepair);
  const opening = await current.authoring.assess(
    {
      kind: "project-opening",
      source: Object.freeze({
        revision: 1 as const,
        files: Object.freeze(
          Object.entries(files).map(([path, text]) =>
            Object.freeze({
              path,
              kind: path.endsWith(".css") ? ("stylesheet" as const) : ("module" as const),
              bytes: E.encode(text),
            }),
          ),
        ),
      }),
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
  const engineOver = (
    view: Parameters<typeof createFinalAuthoringInvocationEngineV1>[0]["history"],
  ) =>
    createFinalAuthoringInvocationEngineV1({
      host: current,
      history: view,
      derivationContext: context,
      delivery: {
        async deliver(accepted) {
          delivered.push(accepted.acceptedRecordId);
          // The real port's head check: only the exact current pending revision delivers.
          const status = acceptedHistory.deliveryStatus();
          if (
            status.kind === "none" ||
            status.accepted.acceptedRecordId !== accepted.acceptedRecordId
          )
            return {
              sourceSynchronization: {
                kind: "held",
                acceptedHead: accepted.head,
                diagnostics: [
                  {
                    code: "KST_DELIVERY_INTEGRITY_FAILED",
                    fault: "system",
                    message: "delivery is not pending for the exact current accepted revision",
                  },
                ],
              },
              application: { kind: "none" },
              servedPromotion: { kind: "none" },
            };
          return {
            sourceSynchronization: { kind: "synchronized", acceptedHead: accepted.head },
            application: { kind: "inactive" },
            servedPromotion: { kind: "none" },
          };
        },
      },
      faults: {
        async afterAuthoringCommit() {
          if (once("afterCommit")) throw new Error("the process ended after COMMIT");
        },
      },
    });
  const reprintOver = (selected: FinalAuthoringInvocationEngineV1) =>
    createProjectReprint({
      engine: selected,
      host: current,
      history: acceptedHistory,
      transport: "mcp",
      ...(options.dirtySourceDrafts === undefined
        ? {}
        : { dirtySourceDrafts: options.dirtySourceDrafts }),
    });
  let engine = engineOver(acceptedHistory);
  let reprint = reprintOver(engine);
  const snapshot = () => {
    const value = current.acceptedSnapshot();
    if (value === null) throw new Error("accepted snapshot is unavailable");
    return value;
  };
  let invocation = 0;
  const invocationId = () => `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}` as const;
  const callAs = (
    id: `ati1_b3:${string}`,
    paths?: readonly [string, ...string[]],
    attachment?: Readonly<{ revision: 1; client: "pi"; key: string }>,
  ) =>
    reprint(
      Object.freeze({
        invocationId: id,
        requestBytes: E.encode(JSON.stringify(paths === undefined ? {} : { paths })),
        ...(paths === undefined ? {} : { paths }),
        ...(attachment === undefined ? {} : { attachment }),
      }),
    );
  const call = (paths?: readonly [string, ...string[]]) => callAs(invocationId(), paths);
  /** The control plane's reprint: every changed path, in accepted chunks of at most 32. */
  const chunked = (paths?: readonly string[]) =>
    reprintInChunksV1(
      {
        host: current,
        history: acceptedHistory,
        reprint,
        mintInvocationId: invocationId,
        ...(options.dirtySourceDrafts === undefined
          ? {}
          : { dirtySourceDrafts: options.dirtySourceDrafts }),
      },
      paths,
    );
  const source = async (): Promise<Record<string, string>> => {
    const selected = snapshot();
    const loaded = await acceptedHistory.readSourcePaths(selected.accepted, Object.keys(files));
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    return Object.fromEntries(loaded.files.map((file) => [file.path, D.decode(file.bytes)]));
  };
  /** Canonical print of one file over the accepted normalized project, comments included. */
  const canonical = async (path: string): Promise<string> => {
    const selected = await current.acceptedNormProject(snapshot());
    if (selected.kind !== "available") throw new Error(JSON.stringify(selected));
    const printed = printProject(selected.project).find((file) => file.path === path);
    if (printed === undefined) throw new Error(`no accepted module ${path}`);
    return printed.text;
  };
  /**
   * Internal-form identity of every authored file: each module's Merkle NF id,
   * which covers every declaration in it. The normalized project revision is
   * excluded: it also hashes import-resolution targets derived from exported
   * declarations' raw text, so a layout-only change to an imported module moves it.
   */
  const objectRevisions = async (): Promise<ReadonlyMap<string, string>> => {
    const selected = await current.acceptedNormProject(snapshot());
    if (selected.kind !== "available") throw new Error(JSON.stringify(selected));
    return new Map(selected.project.files.map((file) => [file.path, file.nf.id]));
  };
  /** The accepted entries after the opening, each with the invocation key its commit recorded. */
  const keys = () => {
    const rows: (string | null)[] = [];
    let at: { acceptedRevisionId: string; acceptedRecordId: string } = snapshot().accepted;
    for (;;) {
      const found = acceptedHistory.lookupRevisionInvocation(at as never);
      if (found.kind === "held") throw new Error(JSON.stringify(found));
      if (found.kind === "absent") {
        // A key-less entry: the opening ends the walk.
        if (at.acceptedRevisionId === committed.accepted.acceptedRevisionId) return rows.reverse();
        throw new Error("an entry after the opening recorded no key");
      }
      rows.push(`${found.key.attachment} ${found.key.invocationId}`);
      if (found.previous === null) return rows.reverse();
      at = found.previous;
    }
  };
  return {
    call,
    callAs,
    invocationId,
    chunked,
    snapshot,
    source,
    canonical,
    crashes,
    delivered,
    keys,
    get engine() {
      return engine;
    },
    /** A fresh engine over the same history and host; `view` replaces the engine's history reads. */
    restart(view: Parameters<typeof engineOver>[0] = acceptedHistory) {
      engine = engineOver(view);
      reprint = reprintOver(engine);
    },
    objectRevisions,
    host: current,
    history: acceptedHistory,
  };
}

const MAIN_WITH_ALIAS = [
  "// kept by canonical print",
  'import { createSignal } from "solid-js";',
  'import { Value } from "./value";',
  "export default function App() {",
  "    const [n, setN] = createSignal(1);",
  '    return <main   className="p-4" onClick={() => setN(n() + 1)}>{n()}<Value /></main>;',
  "}",
  "",
].join("\n");
const VALUE = "// untouched comment\nexport function Value(){ return <span>1</span>; }\n";

describe("reprint", () => {
  test("replaces only the named file with canonical print, keeps identity, replays a retry, and settles a no-op unchanged", async () => {
    let dirty = true;
    const dirtySourceDrafts = vi.fn(async () => dirty);
    const project = await open({ "app/main.tsx": MAIN_WITH_ALIAS, "app/value.tsx": VALUE }, false, {
      dirtySourceDrafts,
    });
    const before = project.snapshot();
    // While a served draft is dirty, reprint refuses KST_HISTORY_STATE_CONFLICT before any work, as restore does.
    const refusal = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_HISTORY_STATE_CONFLICT",
          fault: "user",
          repair: { id: "resolve-history-state", params: { reason: "dirty-draft" } },
        },
      ],
    };
    expect(await project.call(["app/main.tsx"])).toMatchObject(refusal);
    // The control plane refuses before it plans its chunks.
    expect(await project.chunked()).toMatchObject({ chunks: [refusal], remaining: [] });
    expect(dirtySourceDrafts).toHaveBeenCalledTimes(2);
    expect(project.snapshot()).toEqual(before);
    expect(project.keys()).toEqual([]);
    dirty = false;
    // A path the accepted project does not contain is refused without recording an invocation.
    expect(await project.call(["app/missing.tsx"])).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROJECT_CHANGE_INVALID",
          repair: {
            id: "fix-project-change",
            params: { path: "paths", observed: ["app/missing.tsx"] },
          },
        },
      ],
    });
    expect(project.snapshot()).toEqual(before);
    expect(project.keys()).toEqual([]);
    const identity = await project.objectRevisions();
    const printed = await project.canonical("app/main.tsx");
    expect(printed).toContain('class="p-4"');
    expect(printed).not.toContain("className");

    const id = project.invocationId();
    const accepted = await project.callAs(id, ["app/main.tsx"]);
    expect(accepted).toMatchObject({
      kind: "accepted",
      reprinted: ["app/main.tsx"],
      sourceSynchronization: { kind: "synchronized" },
    });
    const after = project.snapshot();
    expect(after.head.seq).toBe(before.head.seq + 1);
    // The internal form is unchanged. Nothing imports app/main.tsx, so the
    // normalized project identity is unchanged too.
    expect(await project.objectRevisions()).toEqual(identity);
    expect(after.head.projectId).toBe(before.head.projectId);
    const source = await project.source();
    expect(source["app/main.tsx"]).toBe(printed);
    expect(source["app/main.tsx"]!.startsWith("// kept by canonical print\nimport ")).toBe(true);
    expect(source["app/value.tsx"]).toBe(VALUE);

    // A retry under the same id returns the retained accepted result; the file now
    // equals its print, so planning first would answer `unchanged`.
    expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
      kind: "accepted",
      reprinted: ["app/main.tsx"],
      snapshot: after,
    });
    expect(project.snapshot()).toEqual(after);

    const again = await project.call(["app/main.tsx"]);
    expect(again).toEqual({ kind: "unchanged", snapshot: after, reprinted: [] });
    expect(project.snapshot()).toEqual(after);
    // History holds the one commit under the call's key.
    expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
  }, 180_000);

  test("reprints every module when no path is named and leaves stylesheets untouched", async () => {
    const css = "/* kept */\n.card { color: red; }\n";
    const main = MAIN_WITH_ALIAS.replace(
      'import { Value } from "./value";',
      'import { Value } from "./value";\nimport "./app.css";',
    );
    const project = await open(
      { "app/main.tsx": main, "app/value.tsx": VALUE, "app/app.css": css },
      false,
    );
    const identity = await project.objectRevisions();
    const printed = {
      main: await project.canonical("app/main.tsx"),
      value: await project.canonical("app/value.tsx"),
    };
    expect(printed.value).not.toBe(VALUE);

    const accepted = await project.call();
    expect(accepted).toMatchObject({
      kind: "accepted",
      reprinted: ["app/main.tsx", "app/value.tsx"],
    });
    // app/value.tsx is imported, so its reformatted export text moves the
    // project revision id; every authored file and declaration keeps its id.
    expect(await project.objectRevisions()).toEqual(identity);
    const source = await project.source();
    expect(source).toEqual({
      "app/main.tsx": printed.main,
      "app/value.tsx": printed.value,
      "app/app.css": css,
    });
    expect(await project.call()).toMatchObject({ kind: "unchanged", reprinted: [] });
  }, 180_000);

  test("reprints commented modules, and refuses the whole call for a comment it cannot place", async () => {
    const main = [
      "// module note",
      "",
      'import { Value } from "./value";',
      "/**",
      " * Shows the value.",
      " */",
      "export default function App() {",
      "    const label = 'value'; // shown beside it",
      '    return <main   class="p-4">{/* the value */}<Value />{label}</main>;',
      "}",
      "",
    ].join("\n");
    const unplaceable =
      'export function Title() { return <div title= /* @ts-ignore */ "hi" />; }\n';
    const project = await open(
      { "app/main.tsx": main, "app/value.tsx": VALUE, "app/title.tsx": unplaceable },
      false,
    );
    const identity = await project.objectRevisions();

    expect(await project.call(["app/main.tsx", "app/value.tsx"])).toMatchObject({
      kind: "accepted",
      reprinted: ["app/main.tsx", "app/value.tsx"],
    });
    expect(await project.objectRevisions()).toEqual(identity);

    // The whole call refuses: no file is printed without one of its comments.
    const before = project.snapshot();
    const at = unplaceable.indexOf("/* @ts-ignore */");
    for (const paths of [["app/title.tsx"], undefined] as const) {
      expect(await project.call(paths)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
            repair: {
              id: "edit-comment-placement",
              params: {
                path: "app/title.tsx",
                start: at,
                end: at + "/* @ts-ignore */".length,
                reason: "unsupported-placement",
              },
            },
          },
        ],
      });
    }
    expect(project.snapshot()).toEqual(before);
    expect((await project.source())["app/title.tsx"]).toBe(unplaceable);
  }, 180_000);

  test("reprints a module in an auto-repair project as its canonical print and keeps identity", async () => {
    // Repair supplies the missing import at opening; project-revision-preparer.test.ts owns its span edits.
    const main = [
      "export default function App() {",
      "    const [n, setN] = createSignal(1);",
      "    return <main   onClick={() => setN(n() + 1)}>{n()}</main>;",
      "}",
      "",
    ].join("\n");
    const project = await open({ "app/main.tsx": main, "app/value.tsx": VALUE }, true);
    const identity = await project.objectRevisions();
    const printed = await project.canonical("app/main.tsx");
    expect(await project.call(["app/main.tsx"])).toMatchObject({
      kind: "accepted",
      reprinted: ["app/main.tsx"],
    });
    expect((await project.source())["app/main.tsx"]).toBe(printed);
    expect(await project.objectRevisions()).toEqual(identity);
  }, 180_000);

  test("keeps interleaved CSS and module import order, and two statements of one module around a CSS import", async () => {
    const main = [
      'import "./a.css";',
      'import { Value } from "./value";',
      'import "./b.css";',
      "export default function App() {",
      '    return <main   className="p-4"><Value /></main>;',
      "}",
      "",
    ].join("\n");
    // Recorded static imports of app/other.tsx: [./setup, ./a.css, ./setup]. Print must not
    // join, move or swap the two `./setup` statements; each keeps its bindings.
    const other = [
      'import { init } from "./setup";',
      'import "./a.css";',
      'import type { Size } from "./setup";',
      "export function Other() {",
      "    const size: Size = init();",
      '    return <main   class="p-4">{size}</main>;',
      "}",
      "",
    ].join("\n");
    const project = await open(
      {
        "app/main.tsx": main,
        "app/value.tsx": VALUE,
        "app/a.css": ".a { color: red; }\n",
        "app/b.css": ".b { color: blue; }\n",
        "app/other.tsx": other,
        "app/setup.ts":
          'import "./s.css";\nexport type Size = number;\nexport function init(): Size { return 1; }\n',
        "app/s.css": ".s { color: blue; }\n",
      },
      false,
    );
    expect(await project.call(["app/main.tsx"])).toMatchObject({
      kind: "accepted",
      reprinted: ["app/main.tsx"],
    });
    const text = (await project.source())["app/main.tsx"]!;
    const at = (needle: string) => text.indexOf(needle);
    expect(at('"./a.css"')).toBeGreaterThanOrEqual(0);
    expect(at('"./a.css"')).toBeLessThan(at('"./value"'));
    expect(at('"./value"')).toBeLessThan(at('"./b.css"'));
    expect(text).toContain('class="p-4"');

    const identity = await project.objectRevisions();
    expect(await project.call(["app/other.tsx"])).toMatchObject({
      kind: "accepted",
      reprinted: ["app/other.tsx"],
    });
    const imports = (await project.source())
      ["app/other.tsx"]!.split("\n")
      .filter((line) => line.startsWith("import "));
    expect(imports).toEqual([
      'import { init } from "./setup";',
      'import "./a.css";',
      'import type { Size } from "./setup";',
    ]);
    expect(await project.objectRevisions()).toEqual(identity);
  }, 180_000);

  test("plans reprint without parsing either source", async () => {
    const project = await open({ "app/main.tsx": MAIN_WITH_ALIAS, "app/value.tsx": VALUE }, false);
    await project.canonical("app/main.tsx");
    let planned = false;
    const reprint = createProjectReprint({
      host: project.host,
      history: project.history,
      transport: "mcp",
      engine: {
        run: (input) =>
          project.engine.run({
            ...input,
            async plan(snapshot) {
              const value = await input.plan(snapshot);
              // Planning has finished; leave capture on to prove it observes gate parsing.
              planned = true;
              expect(REPRINT_PARSE_CALLS.calls).toEqual([]);
              return value;
            },
          }),
      },
    });
    REPRINT_PARSE_CALLS.calls.length = 0;
    REPRINT_PARSE_CALLS.active = true;
    try {
      expect(
        await reprint({
          invocationId: project.invocationId(),
          requestBytes: E.encode("reprint-no-parse"),
          paths: ["app/main.tsx"],
        }),
      ).toMatchObject({ kind: "accepted" });
      expect(planned).toBe(true);
      expect(REPRINT_PARSE_CALLS.calls).toContain("createSourceFile");
    } finally {
      REPRINT_PARSE_CALLS.active = false;
    }
  }, 180_000);

  test("the tool refuses more than 64 changed files; the control plane reprints them in accepted chunks", async () => {
    const files: Record<string, string> = {
      "app/main.tsx": MAIN_WITH_ALIAS.replace("<Value />", "").replace(
        'import { Value } from "./value";\n',
        "",
      ),
    };
    for (let index = 0; index < 66; index += 1) {
      const name = `V${String(index).padStart(2, "0")}`;
      files[`app/v${String(index).padStart(2, "0")}.tsx`] =
        `// ${name}\nexport function ${name}(){ return <span>${index}</span>; }\n`;
    }
    const project = await open(files, false);
    const before = project.snapshot();
    const refused = await project.call();
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID", repair: { params: { path: "paths" } } }],
    });
    expect(project.snapshot()).toEqual(before);
    expect(project.keys()).toEqual([]);

    const changed = Object.keys(files).sort();
    const printed = Object.fromEntries(
      await Promise.all(changed.map(async (path) => [path, await project.canonical(path)])),
    );
    const batch = await project.chunked();
    expect(batch.remaining).toEqual([]);
    expect(batch.chunks.map((chunk) => chunk.kind)).toEqual(["accepted", "accepted"]);
    const reprinted = batch.chunks.flatMap((chunk) =>
      chunk.kind === "accepted" ? [...chunk.reprinted] : [],
    );
    expect(reprinted).toEqual(changed);
    expect(
      batch.chunks.map((chunk) => (chunk.kind === "accepted" ? chunk.reprinted.length : 0)),
    ).toEqual([64, changed.length - 64]);
    expect(project.snapshot().head.seq).toBe(before.head.seq + 2);
    expect(await project.source()).toEqual(printed);
    expect(await project.chunked()).toMatchObject({
      chunks: [{ kind: "unchanged" }],
      remaining: [],
    });
  }, 300_000);

  describe("across a crash", () => {
    const FILES = { "app/main.tsx": MAIN_WITH_ALIAS, "app/value.tsx": VALUE };

    test("K1: a crash before COMMIT stores nothing; the retry after a restart commits once", async () => {
      const project = await open(FILES, false);
      const before = project.snapshot();
      const id = project.invocationId();
      project.crashes.beforeCommit = true;
      expect((await project.callAs(id, ["app/main.tsx"])).kind).not.toBe("accepted");
      expect(project.snapshot()).toEqual(before);
      expect(project.keys()).toEqual([]);
      project.restart();
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "accepted",
        reprinted: ["app/main.tsx"],
      });
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
    }, 180_000);

    test("K2: after a crash past COMMIT the retry after a restart commits nothing and answers the same paths", async () => {
      const project = await open(FILES, false);
      const id = project.invocationId();
      project.crashes.afterCommit = true;
      // In process the lost reply answers `reconciling`; a real crash answers nothing.
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({ kind: "reconciling" });
      const after = project.snapshot();
      project.restart();
      // The file now equals its print: a re-planned retry would answer `unchanged`.
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "accepted",
        reprinted: ["app/main.tsx"],
        snapshot: after,
      });
      expect(project.snapshot()).toEqual(after);
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
    }, 180_000);

    test("K3: a retry after a restart answers the answered call from history", async () => {
      const project = await open(FILES, false);
      const id = project.invocationId();
      const first = await project.callAs(id);
      expect(first).toMatchObject({ kind: "accepted" });
      const after = project.snapshot();
      project.restart();
      const retried = await project.callAs(id);
      expect(retried).toMatchObject({
        kind: "accepted",
        snapshot: after,
        reprinted: (first as { reprinted: readonly string[] }).reprinted,
      });
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
    }, 180_000);

    test("K4: a COMMIT whose reply was lost answers reconciling; the retry finds the commit", async () => {
      const project = await open(FILES, false);
      const id = project.invocationId();
      project.crashes.afterCommitReported = true;
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "reconciling",
        diagnostics: [{ code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN" }],
      });
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
      const committed = project.history.accepted()!;
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "accepted",
        reprinted: ["app/main.tsx"],
        snapshot: {
          accepted: {
            acceptedRevisionId: committed.acceptedRevisionId,
            acceptedRecordId: committed.acceptedRecordId,
          },
        },
      });
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
    }, 180_000);

    test("answers reconciling while history is poisoned and commits once it reopens", async () => {
      const project = await open(FILES, false);
      const before = project.snapshot();
      const id = project.invocationId();
      const poisoned = {
        code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
        fault: "system",
        message: "accepted history is poisoned",
      } as const;
      project.restart({
        lookupInvocation: () => ({ kind: "held", diagnostics: [poisoned] }) as never,
        loadAcceptedRevision: (selector) => project.history.loadAcceptedRevision(selector),
      });
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "reconciling",
        diagnostics: [poisoned],
      });
      expect(project.snapshot()).toEqual(before);
      project.restart();
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({ kind: "accepted" });
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
    }, 180_000);

    test("a retry after a restart and another caller's commit answers its own commit once", async () => {
      const project = await open(FILES, false);
      const id = project.invocationId();
      project.crashes.afterCommit = true;
      await project.callAs(id, ["app/main.tsx"]);
      const own = project.snapshot();
      project.restart();
      const other = project.invocationId();
      expect(await project.callAs(other, ["app/value.tsx"])).toMatchObject({
        kind: "accepted",
        reprinted: ["app/value.tsx"],
      });
      const head = project.snapshot();
      const deliveries = project.delivered.length;
      // Its revision is no longer the head: nothing is delivered for it, and it says so.
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "accepted",
        reprinted: ["app/main.tsx"],
        snapshot: own,
        diagnostics: [],
        sourceSynchronization: { kind: "superseded", acceptedHead: own.head },
        application: { kind: "none" },
        servedPromotion: { kind: "none" },
      });
      expect(project.delivered).toHaveLength(deliveries);
      expect(project.snapshot()).toEqual(head);
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`, `engine:reprint/mcp ${other}`]);
    }, 180_000);

    test("a resend of an answered id keeps its answer while a draft is dirty; a new call refuses", async () => {
      let dirty = false;
      const project = await open(FILES, false, { dirtySourceDrafts: async () => dirty });
      const id = project.invocationId();
      const first = await project.callAs(id, ["app/main.tsx"]);
      expect(first).toMatchObject({ kind: "accepted", reprinted: ["app/main.tsx"] });
      dirty = true;
      expect(await project.callAs(id, ["app/main.tsx"])).toEqual(first);
      // After a restart the answer comes from history, still before the check.
      project.restart();
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
        kind: "accepted",
        reprinted: ["app/main.tsx"],
        snapshot: (first as { snapshot: unknown }).snapshot,
      });
      const fresh = project.invocationId();
      const dirtyDraft = {
        kind: "refused",
        diagnostics: [
          { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "dirty-draft" } } },
        ],
      };
      expect(await project.callAs(fresh, ["app/value.tsx"])).toMatchObject(dirtyDraft);
      // The refusal is not kept: once the draft is clean the same id runs.
      dirty = false;
      expect(await project.callAs(fresh, ["app/value.tsx"])).toMatchObject({ kind: "accepted" });
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`, `engine:reprint/mcp ${fresh}`]);
    }, 180_000);

    test("two concurrent calls with one id commit once and answer alike", async () => {
      const project = await open(FILES, false);
      const before = project.snapshot();
      const id = project.invocationId();
      const [first, second] = await Promise.all([
        project.callAs(id, ["app/main.tsx"]),
        project.callAs(id, ["app/main.tsx"]),
      ]);
      expect(first).toMatchObject({ kind: "accepted", reprinted: ["app/main.tsx"] });
      expect(second).toEqual(first);
      expect(project.snapshot().head.seq).toBe(before.head.seq + 1);
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`]);
    }, 180_000);

    test("a source target's save neither answers a reprint id nor counts a reprint as its own save", async () => {
      const project = await open(FILES, false);
      const basis = { kind: "project" as const, snapshot: project.snapshot() };
      const id = project.invocationId();
      expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({ kind: "accepted" });
      const adapter = createProjectSourceTargetAdapterV1({
        host: project.host,
        history: project.history,
        derivationContext: context,
        deliver: async () => undefined,
        entryModule: "app/main.tsx",
      });
      const found = await adapter.lookupInvocation(id);
      expect(found).toMatchObject({ kind: "saved", key: { attachment: "engine:reprint/mcp" } });
      const key = (found as { key: { attachment: string } }).key.attachment;
      // `savesSince` walks back from the head only through the conversation's own saves.
      expect(await adapter.savesSince(basis as never, "b3:conversation")).toBeNull();
      expect(await adapter.savesSince(basis as never, key)).toBe(1);
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: { kind: "project" },
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      await expect(
        coordinator.mutate({
          invocationId: id,
          attachmentKey: "fresh",
          basis: { kind: "project", snapshot: project.snapshot() },
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "app/value.tsx",
                replacements: [{ oldText: "Value", newText: "Value" }],
              },
            ],
          },
        } as never),
      ).rejects.toThrow("invocation retry changed its exact target request");
      // `karst confirm` of a reprint id holds no confirmation of this target's; recovery conflicts.
      expect(await coordinator.confirm(id as never, {}, undefined)).toBeNull();
      await expect(coordinator.recover(id as never)).rejects.toThrow(
        "invocation retry changed its exact target request",
      );
      // Nor does a confirm answer a save this coordinator holds no record of.
      const save = project.invocationId();
      expect(
        await coordinator.mutate({
          invocationId: save,
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "app/value.tsx",
                replacements: [{ oldText: "<span>1</span>", newText: "<span>2</span>" }],
              },
            ],
          },
        } as never),
      ).toMatchObject({ status: "saved" });
      const other = createSourceTargetAuthoringCoordinatorV1({
        target: { kind: "project" },
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      expect(await other.confirm(save as never, {}, undefined)).toBeNull();
      expect(project.keys()).toEqual([`engine:reprint/mcp ${id}`, `${project.keys()[1]}`]);
      expect(project.keys()[1]).toMatch(/^b3:[0-9a-f]{32} /);
    }, 180_000);

    test("a conversation keyed like an engine attachment does not follow a reprint as its own save", async () => {
      const project = await open(FILES, false);
      const adapter = createProjectSourceTargetAdapterV1({
        host: project.host,
        history: project.history,
        derivationContext: context,
        deliver: async () => undefined,
        entryModule: "app/main.tsx",
      });
      const asked: string[] = [];
      const backing = createMemorySourceTargetAuthoringBackingV1();
      /** A coordinator process on the one backing; each new one follows its drafts' own saves. */
      const start = () =>
        createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter: {
            ...adapter,
            savesSince: (from, attachment) => {
              asked.push(attachment);
              return adapter.savesSince(from, attachment);
            },
          },
          backing,
        });
      const coordinator = start();
      const conversation = "engine:reprint/mcp";
      // A refused edit leaves the conversation's draft dirty on the current head.
      const drafted = await coordinator.mutate({
        invocationId: project.invocationId(),
        attachmentKey: conversation,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [
            {
              kind: "replace",
              path: "app/value.tsx",
              replacements: [{ oldText: "<span>1</span>", newText: "<span>{missing}</span>" }],
            },
          ],
        },
      } as never);
      expect(drafted, JSON.stringify(drafted)).toMatchObject({ draft: { dirty: true } });
      const basis = (await coordinator.observe(conversation)).basis;
      expect(await project.call(["app/main.tsx"])).toMatchObject({ kind: "accepted" });
      // After a restart the draft asks whether only its own saves moved the head: the draft key is
      // the conversation key's hash, never history's raw engine attachment, so the reprint is not
      // its save and its edits stay.
      const observed = await start().observe(conversation);
      expect(asked).toEqual([expect.stringMatching(/^b3:[0-9a-f]{32}$/)]);
      expect(await adapter.savesSince(basis as never, asked[0]!)).toBeNull();
      expect(await adapter.savesSince(basis as never, conversation)).toBe(1);
      expect(observed.draft).toMatchObject({ dirty: true });
      expect(observed.files.find((file) => file.path === "app/value.tsx")?.source).toContain(
        "{missing}",
      );
    }, 180_000);
  });
});

// ── program promotion through the real invocation engine ─────────────

const PANEL: readonly ProgramSourceFile[] = [
  {
    path: "karst-programs/demo/Panel.tsx",
    source:
      'import { Value } from "../../app/value";\nexport function Panel() { return <section><Value /></section>; }\n',
  },
];

/** One saved program revision whose application is `files` (the service reads a stubbed durable occurrence). */
async function programRevision(files: Files, program: readonly ProgramSourceFile[] = PANEL) {
  const appFiles = Object.entries(files).map(([path, text]) => ({
    path,
    kind: path.endsWith(".css") ? ("stylesheet" as const) : ("module" as const),
    bytes: E.encode(text),
  }));
  const selector = {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
  };
  const store = new MemoryProgramStore({
    projectId: "local-app:promotion" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store,
    history: {
      readCatalogRecords: () => new Map(),
      accepted: () => selector as never,
      loadAcceptedRevision: async (at) =>
        ({
          kind: "loaded",
          value: { ...at, admissionConfiguration: context().admissionConfiguration },
          material: { source: { revision: 1, files: appFiles } },
          work: {},
        }) as never,
    },
    dependencies: async () => ({ dependsOn: () => false }),
  });
  const created = await service.create({ programId: "demo", files: program });
  if (created.kind !== "saved") throw new Error(JSON.stringify(created));
  return { service, revisionId: created.revision.revisionId };
}

describe("program promotion", () => {
  const APP_FILES = { "app/main.tsx": MAIN_WITH_ALIAS, "app/value.tsx": VALUE };

  async function promotion(
    options: OpenOptions = {},
    engine?: (base: ProgramPromotionPorts["engine"]) => ProgramPromotionPorts["engine"],
    program: readonly ProgramSourceFile[] = PANEL,
  ) {
    const project = await open(APP_FILES, false, options);
    const seed = await programRevision(APP_FILES, program);
    const promoteWith = (selected: ProgramPromotionPorts["engine"]) =>
      createProgramPromotion({
        engine: selected,
        history: project.history,
        programs: seed.service,
        transport: "program-direct",
      });
    // Reads the project's current engine, so a restart takes effect.
    const direct = promoteWith({ run: (input) => project.engine.run(input) });
    const promote =
      engine === undefined
        ? direct
        : promoteWith(engine({ run: (input) => project.engine.run(input) }));
    const request = (invocationId: `ati1_b3:${string}`, targetRoot = "app/widgets") =>
      Object.freeze({
        programId: "demo",
        revisionId: seed.revisionId,
        targetRoot,
        invocationId,
      });
    const read = async (path: string) => {
      const loaded = await project.history.readSourcePaths(project.snapshot().accepted, [path]);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      return D.decode(loaded.files[0]!.bytes);
    };
    return { project, seed, promote, direct, request, read };
  }

  test("accepts the promoted module as ordinary source; a retry replays it; the same root then refuses before begin", async () => {
    const { project, seed, promote, request, read } = await promotion();
    const before = project.snapshot();
    const id = project.invocationId();
    const accepted = await promote(request(id));
    expect(accepted).toMatchObject({ kind: "accepted", promoted: ["app/widgets/Panel.tsx"] });
    const after = project.snapshot();
    expect(after.head.seq).toBe(before.head.seq + 1);
    const panel = await read("app/widgets/Panel.tsx");
    expect(panel).toContain('import { Value } from "../value";');
    expect(await project.source()).toEqual(APP_FILES);
    expect(project.keys()).toEqual([`engine:program-promote/program-direct ${id}`]);

    // A retry returns the held outcome without planning.
    expect(await promote(request(id))).toMatchObject({
      kind: "accepted",
      promoted: ["app/widgets/Panel.tsx"],
      snapshot: after,
    });
    expect(project.snapshot()).toEqual(after);

    const again = await promote(request(project.invocationId()));
    expect(again).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
          repair: { params: { reason: "target-exists", paths: ["app/widgets/Panel.tsx"] } },
        },
      ],
    });
    expect(project.keys()).toHaveLength(1);
    expect((await seed.service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      seed.revisionId,
    ]);
  }, 180_000);

  test("two promotions to one root run one after the other: the second refuses and replays its refusal", async () => {
    const { project, promote, request } = await promotion();
    const first = project.invocationId();
    const second = project.invocationId();
    const [accepted, refused] = await Promise.all([
      promote(request(first)),
      promote(request(second)),
    ]);
    expect(accepted).toMatchObject({ kind: "accepted", promoted: ["app/widgets/Panel.tsx"] });
    const targetExists = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
          repair: { params: { reason: "target-exists", paths: ["app/widgets/Panel.tsx"] } },
        },
      ],
    };
    expect(refused).toMatchObject(targetExists);
    expect(project.keys()).toEqual([`engine:program-promote/program-direct ${first}`]);
    // A retry of the refused id replays its refusal in this process.
    expect(await promote(request(second))).toEqual(refused);
  }, 180_000);

  /** A source change replacing app/main.tsx with its canonical print, as reprint plans it. */
  async function printChange(project: Awaited<ReturnType<typeof promotion>>["project"]) {
    const basis = project.snapshot();
    const loaded = await project.history.readSourcePaths(basis.accepted, ["app/main.tsx"]);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    return Object.freeze({
      kind: "source-change" as const,
      version: 1 as const,
      basis,
      changes: Object.freeze([
        Object.freeze({
          operation: "replace-source-unit" as const,
          path: "app/main.tsx",
          expectedContentHash: loaded.files[0]!.contentHash,
          source: E.encode(await project.canonical("app/main.tsx")),
        }),
      ] as const),
    });
  }
  test("a confirmation-required reprint holds no later reprint, promotion or writer outside the engine", async () => {
    const { project, promote, request } = await promotion();
    const before = project.snapshot();
    POLICY.confirm = true;
    const held = project.invocationId();
    expect(await project.callAs(held, ["app/main.tsx"])).toMatchObject({
      kind: "confirmation-required",
    });
    expect(project.snapshot()).toEqual(before);
    POLICY.confirm = false;

    // A source-target accept, upgrade or restore commits through the host, not the engine.
    const direct = await project.host.authoring.assess(
      {
        kind: "project-source",
        change: await printChange(project),
        derivationContext: context(),
        metadata: Object.freeze({ milestoneId: null }),
      } as never,
      new AbortController().signal,
    );
    if (direct.kind !== "ready") throw new Error(JSON.stringify(direct));
    expect(
      await project.host.authoring.commit(
        direct.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      ),
    ).toMatchObject({ kind: "accepted" });

    POLICY.confirm = true;
    expect(await project.call(["app/value.tsx"])).toMatchObject({ kind: "confirmation-required" });
    POLICY.confirm = false;
    expect(await project.call(["app/value.tsx"])).toMatchObject({
      kind: "accepted",
      reprinted: ["app/value.tsx"],
    });
    expect(await promote(request(project.invocationId()))).toMatchObject({
      kind: "accepted",
      promoted: ["app/widgets/Panel.tsx"],
    });
    expect(project.snapshot().head.seq).toBe(before.head.seq + 3);
    if (project.engine.dispose === undefined) throw new Error("authoring disposal is unavailable");
    await expect(project.engine.dispose()).resolves.toBeDefined();
  }, 240_000);

  test("K1 and K2 for promotion: a retry after a restart commits once and answers the same paths", async () => {
    const { project, promote, request } = await promotion();
    const lost = project.invocationId();
    project.crashes.beforeCommit = true;
    expect((await promote(request(lost))).kind).not.toBe("accepted");
    expect(project.keys()).toEqual([]);
    project.restart();
    project.crashes.afterCommit = true;
    expect(await promote(request(lost))).toMatchObject({ kind: "reconciling" });
    const after = project.snapshot();
    project.restart();
    // Re-planned, the root would now refuse `target-exists`.
    expect(await promote(request(lost))).toMatchObject({
      kind: "accepted",
      promoted: ["app/widgets/Panel.tsx"],
      snapshot: after,
    });
    expect(project.keys()).toEqual([`engine:program-promote/program-direct ${lost}`]);
  }, 180_000);

  test("a promotion id is not a reprint's: the other caller's retry refuses", async () => {
    const { project, promote, request } = await promotion();
    const id = project.invocationId();
    expect(await promote(request(id))).toMatchObject({ kind: "accepted" });
    project.restart();
    expect(await project.callAs(id, ["app/main.tsx"])).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TOOL_INVOCATION_ID_REUSED" }],
    });
    expect(project.keys()).toEqual([`engine:program-promote/program-direct ${id}`]);
  }, 180_000);
});
