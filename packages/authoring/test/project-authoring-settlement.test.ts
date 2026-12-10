import { SolidCatalogSurface } from "../src/solid-catalog-surface.js";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { applyNfOperationsV1, nfOutcomeWrittenSourcesV1 } from "@karst/nf-transform/nf-operations";
import { NO_CATALOG_RECORDS_V1, type NormNode } from "@karst/nf-core";
import { NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT } from "@karst/client-runtime/image-shared";
import { asReleaseImageId, type FinalProjectHeadRefV2 } from "@karst/atlas";

import { resolvedDerivationContextV1 } from "../src/project-revision-codecs.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";
import { createProjectAdmissionPolicyV1 } from "../src/project-admission-policy.js";
import type { PreparedProjectAdmissionPolicyFactsV1 } from "../src/project-admission-policy-facts.js";
import { acceptedProjectRevisionV3, zeroGateWorkReport } from "../src/project-revision-codecs.js";
import { acceptedAuthoredSitePublicationFromAttemptV1 } from "../src/accepted-authored-site-attempt.js";
import { type ColdFactSnapshot } from "../src/project-revision-preparer.js";
import type { PreparedRevisionV3 } from "../src/project-revision-values.js";
import { materializeClientRevisionPublicationOwnerV1 } from "../src/client-revision.js";
import {
  createProjectRevisionPreparer,
  type ColdPreparationOwnerProviderV1,
  type PreparationOutcome,
  type PreparedRevisionHandoffV1,
} from "../src/project-revision-preparer-join.js";
import {
  createAcceptedHistoryPreparationAdaptersV1,
  type AcceptedProjectHistory,
  type NativeAcceptedProjectHistory,
} from "../src/accepted-project-history/history.js";
import {
  createFileAcceptedProjectHistory,
  openFileAcceptedProjectHistory,
} from "../src/accepted-project-history/file-composition.js";
import {
  abandonProjectAuthoringAttemptV1,
  createProjectAuthoring,
  disposeProjectAuthoringAttemptsV1,
  keepProjectAuthoringAttemptV1,
  takeKeptProjectAuthoringAttemptV1,
  type FinalProjectAuthoringRequestV1,
  type FinalProjectDeliveryBuilderV1,
  type ProjectAuthoringBasisV1,
  type ProjectAuthoringCandidateV2,
  type ProjectOperationsServiceV1,
} from "../src/project-authoring.js";
import type { CompileRevisionPorts } from "../src/client-revision-core.js";
import { gateAssessmentAttempt } from "../src/project-authoring-proof.js";
import type { FinalAuthoringPolicyAuthorityV1 } from "../src/authoring-policy.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import { optimisticMappingsOfCompileWitness } from "../src/native-router-query-census.js";
import type { SourceUnitChangeV1 } from "../src/project-source-change.js";
import { createInstalledCheckerSelectionOwnerV1 } from "../../project-service/src/installed-checker-selection.js";
import type { InstalledCheckerVerdictBackendV1 } from "@karst/ts-checker";
import { ClientCompileError } from "@karst/client-compiler";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import type {
  ProjectInstalledCheckerBackendFactoryV1,
  ProjectInstalledCheckerBackendSelectorV1,
} from "../src/project-installed-checker-verdict.js";
import {
  bindFinalAuthoringCoordinator,
  checkerSelectionOwner,
  claimEcosystemBuilder,
  context,
  E,
  EMPTY_T5C_HISTORY_WORK,
  exactCanonicalProjectSourceDelta,
  executionOwnersFor,
  affectedExecutionOwnersFor,
  PNG,
  PROFILE,
  selectedCheckerContext,
  t3jProjectSource,
  t3jStyleProvider,
  t5cEcosystemCandidateArtifactBytes,
  twoPhaseOwnersV1,
  useInstalledCheckerFixture,
} from "./project-preparation-fixture.js";

useInstalledCheckerFixture();

/**
 * While `changed` is set, an early check never adopts the prepared targets, as when they moved.
 * `supplied` holds the targets the join last asked an early check to adopt.
 */
const earlyTargets = vi.hoisted(() => ({ changed: false, supplied: undefined as unknown }));
vi.mock("../src/project-installed-checker-verdict.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/project-installed-checker-verdict.js")>();
  return {
    ...actual,
    createProjectInstalledCheckerVerdictProviderV1(
      ...args: Parameters<typeof actual.createProjectInstalledCheckerVerdictProviderV1>
    ) {
      const provider = actual.createProjectInstalledCheckerVerdictProviderV1(...args);
      return Object.freeze({
        ...provider,
        earlySuccessor(...early: Parameters<typeof provider.earlySuccessor>) {
          const check = provider.earlySuccessor(...early);
          return Object.freeze({
            ...check,
            checked: check.checked.then((value) =>
              Object.freeze({
                ...value,
                adopts: (targets: Parameters<typeof value.adopts>[0]) => {
                  earlyTargets.supplied = targets;
                  return !earlyTargets.changed && value.adopts(targets);
                },
              }),
            ),
          });
        },
      });
    },
  };
});

// Acceptance through the final authoring coordinator over a durable history: settlement of every
// prepared terminal, commit holds, restart recovery, and file-route admission.
const t5cCheckerByHistory = new WeakMap<
  NativeAcceptedProjectHistory,
  ReturnType<typeof createInstalledCheckerSelectionOwnerV1>
>();
const t5cDeliveryByPreparer = new WeakMap<object, FinalProjectDeliveryBuilderV1>();

/** `selector` whose checker backends pass through `wrap`; each factory is wrapped once. */
function wrappedCheckerSelector(
  selector: ProjectInstalledCheckerBackendSelectorV1,
  wrap: (backend: InstalledCheckerVerdictBackendV1) => InstalledCheckerVerdictBackendV1,
): ProjectInstalledCheckerBackendSelectorV1 {
  const factories = new WeakMap<object, ProjectInstalledCheckerBackendFactoryV1>();
  return Object.freeze({
    async select(...args: Parameters<ProjectInstalledCheckerBackendSelectorV1["select"]>) {
      const selection = await selector.select(...args);
      let factory = factories.get(selection.factory);
      if (factory === undefined) {
        const inner = selection.factory;
        factory = Object.freeze({
          ...inner,
          async create() {
            const created = await inner.create();
            return created.kind === "ready"
              ? { ...created, backend: wrap(created.backend) }
              : created;
          },
        });
        factories.set(inner, factory);
      }
      return Object.freeze({ ...selection, factory });
    },
  });
}

async function t5cHarness(
  history: NativeAcceptedProjectHistory,
  options: {
    readonly productionOwners?: boolean;
    readonly helmRoot?: boolean;
    readonly checkerBackend?: (
      backend: InstalledCheckerVerdictBackendV1,
    ) => InstalledCheckerVerdictBackendV1;
    /** Wraps the production owners' client ecosystem builder. */
    readonly ecosystemBuilder?: (builder: EcosystemBundleBuilder) => EcosystemBundleBuilder;
    /** Wraps the owner provider. */
    readonly owners?: (owners: ColdPreparationOwnerProviderV1) => ColdPreparationOwnerProviderV1;
    /** The policy's verdict; it allows by default. */
    readonly evaluatePolicy?: FinalAuthoringPolicyAuthorityV1["evaluate"];
  } = {},
) {
  const recovered = await history.recover();
  if (recovered.kind !== "recovered") throw new Error(JSON.stringify(recovered));
  const installedChecker = checkerSelectionOwner();
  const openingContext = installedChecker.select(context()).context;
  t5cCheckerByHistory.set(history, installedChecker);
  const adapters = createAcceptedHistoryPreparationAdaptersV1(history);
  const style = t3jStyleProvider({
    async loadAccepted(occurrence, signal) {
      const accepted = history.accepted();
      if (
        accepted === null ||
        accepted.acceptedRevisionId !== occurrence.acceptedRevisionId ||
        accepted.acceptedRecordId !== occurrence.acceptedRecordId
      ) {
        return {
          kind: "held" as const,
          diagnostics: [
            {
              code: "KST_HISTORY_INTEGRITY_FAILED",
              fault: "system" as const,
              message: "accepted style occurrence is not current",
              repair: {
                id: "report-system-fault",
                params: { component: "accepted-history-integrity" },
              },
            },
          ] as const,
        };
      }
      const loaded = await adapters.recovery.loadStyle(accepted, signal);
      if (loaded.kind === "loaded") return loaded;
      return {
        kind: "held" as const,
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system" as const,
            message: "accepted style material is unavailable",
            repair: {
              id: "report-system-fault",
              params: { component: "accepted-history-integrity" },
            },
          },
        ] as const,
      };
    },
  });
  // The head the next accepted revision takes; both owner providers compile against it.
  const nextRosterHead = async (
    normalizedProjectRevisionId: FinalProjectHeadRefV2["projectId"],
  ): Promise<FinalProjectHeadRefV2> => {
    const accepted = history.accepted();
    if (accepted !== null)
      return Object.freeze({
        sessionId: accepted.head.sessionId,
        walEpoch: accepted.head.walEpoch,
        seq: accepted.head.seq + 1,
        projectId: normalizedProjectRevisionId,
      });
    const attempt = await history.checkpoint();
    if (attempt.kind !== "checkpoint" || attempt.checkpoint.head !== null) {
      throw new Error("opening history checkpoint required");
    }
    return Object.freeze({
      sessionId: attempt.checkpoint.sessionId,
      walEpoch: attempt.checkpoint.walEpoch,
      seq: 0,
      projectId: normalizedProjectRevisionId,
    });
  };
  const productionOwners =
    options.productionOwners === true
      ? createProjectOwnerProviderV1({
          projectId: "architecture-105-t5c",
          tenantId: "architecture-105-t5c",
          activationId: hashCanonicalId("b3:", E.encode("architecture-105-t5c-activation")),
          linkedProfile: PROFILE,
          clientPorts: Object.freeze({
            publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
              Object.freeze({
                imageId: asReleaseImageId(
                  hashCanonicalId(
                    "b3:",
                    Uint8Array.from(Buffer.concat(modules.map((module) => module.bytes))),
                  ),
                ),
              }),
          }),
          preferredModule: "app/main.tsx",
          sourceRosterHead: nextRosterHead,
          clientEcosystemBuilder: await claimEcosystemBuilder(undefined, installedChecker).then(
            (builder) => options.ecosystemBuilder?.(builder) ?? builder,
          ),
          ...(options.helmRoot === true ? { helmRoot: true } : {}),
        })
      : undefined;
  const unwrappedOwners: ColdPreparationOwnerProviderV1 =
    productionOwners !== undefined
      ? productionOwners
      : twoPhaseOwnersV1({
          async prepare(snapshot: ColdFactSnapshot) {
            return {
              kind: "prepared" as const,
              owners: await executionOwnersFor(snapshot, {
                installedChecker,
                authoredSiteHead: await nextRosterHead(
                  snapshot.normalized.revision.normalizedProjectRevisionId,
                ),
              }),
            };
          },
          async prepareAccepted(snapshot: ColdFactSnapshot, acceptedHead: FinalProjectHeadRefV2) {
            return {
              kind: "prepared" as const,
              owners: await executionOwnersFor(snapshot, {
                installedChecker,
                authoredSiteHead: acceptedHead,
              }),
            };
          },
          async prepareAffected(
            request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
          ) {
            return affectedExecutionOwnersFor(request, {
              authoredSiteHead: await nextRosterHead(
                request.prospective.normalized.revision.normalizedProjectRevisionId,
              ),
            });
          },
        });
  const owners = options.owners?.(unwrappedOwners) ?? unwrappedOwners;
  const preparation = createProjectRevisionPreparer({
    installedChecker:
      options.checkerBackend === undefined
        ? installedChecker.backendSelector
        : wrappedCheckerSelector(installedChecker.backendSelector, options.checkerBackend),
    facts: adapters.facts,
    owners,
    solidCatalog: SolidCatalogSurface.open(),
    style: style.provider,
    recovery: adapters.recovery,
  });
  const settle = vi.fn(preparation.settlement.settle.bind(preparation.settlement));
  const coordinatedPreparation = Object.freeze({
    ...preparation,
    settlement: Object.freeze({ settle, keepAsBasis: preparation.settlement.keepAsBasis }),
  });
  const artifactsByPrepared = new Map<
    PreparedRevisionV3["preparedId"],
    readonly {
      readonly id: string;
      readonly bytes: Uint8Array;
    }[]
  >();
  const delivery: FinalProjectDeliveryBuilderV1 = Object.freeze({
    async build({
      prepared,
      occurrence,
      sourceTarget,
      expectedWorkspaceRevision,
    }: Parameters<FinalProjectDeliveryBuilderV1["build"]>[0]) {
      const handoff = coordinatedPreparation.preparedHandoff(prepared);
      if (handoff === undefined) {
        throw new TypeError("T5C delivery requires exact prepared owners");
      }
      const owners = handoff.facts.ownerOutputs;
      const client = await materializeClientRevisionPublicationOwnerV1(owners.client);
      const browser = E.encode("architecture-105-t5c-browser-shell");
      const serving = E.encode("architecture-105-t5c-serving-contract");
      const artifacts = [
        ...(client.cold === undefined ? [] : [{ id: client.cold.hash, bytes: client.cold.bytes }]),
        { id: owners.server.artifactAuthorityId, bytes: owners.server.artifactBytes },
        ...(owners.client.ecosystem === undefined
          ? []
          : [
              {
                id: owners.client.ecosystem.identity.ecosystemCandidateDigest,
                bytes: t5cEcosystemCandidateArtifactBytes({
                  ...owners.client.ecosystem.identity,
                  module: owners.client.ecosystem.module,
                }),
              },
              {
                id: owners.client.ecosystem.module.hash,
                bytes: owners.client.ecosystem.module.bytes,
              },
              {
                id: owners.client.ecosystem.library.hash,
                bytes: owners.client.ecosystem.library.bytes,
              },
            ]),
        { id: hashCanonicalId("b3:", browser), bytes: browser },
        { id: hashCanonicalId("b3:", serving), bytes: serving },
      ].map((artifact) => Object.freeze(artifact));
      artifactsByPrepared.set(prepared.preparedId, Object.freeze(artifacts));
      return Object.freeze({
        revision: 4 as const,
        head: occurrence.head,
        sourceManifestId: occurrence.sourceManifestId,
        projectAssetManifestId: occurrence.projectAssetManifestId,
        content: Object.freeze({
          kind: "install-required" as const,
          expectedWorkspaceRevision: expectedWorkspaceRevision ?? null,
        }),
        normalizedProjectRevisionId: occurrence.normalizedProjectRevisionId,
        sourceTarget,
        clientArtifactId: client.compilerExecutionId,
        libraryModuleIds: client.cold === undefined ? [] : [client.cold.hash as `b3:${string}`],
        serverArtifactId: owners.server.artifactAuthorityId,
        ...(prepared.ecosystem === undefined ? {} : { ecosystem: prepared.ecosystem }),
        ...(prepared.style === undefined
          ? {}
          : {
              style: Object.freeze({
                acceptedStyleStateId: prepared.style.acceptedStyleStateId,
                styleArtifactId: prepared.style.artifactId,
              }),
            }),
        browserShellRuntimeId: hashCanonicalId("b3:", browser),
        servingContractId: hashCanonicalId("b3:", serving),
      });
    },
    artifacts({ prepared }: Parameters<FinalProjectDeliveryBuilderV1["artifacts"]>[0]) {
      const artifacts = artifactsByPrepared.get(prepared.preparedId);
      if (artifacts === undefined) throw new TypeError("T5C delivery artifacts are absent");
      return artifacts;
    },
  });
  t5cDeliveryByPreparer.set(coordinatedPreparation.preparer, delivery);
  const policy: FinalAuthoringPolicyAuthorityV1 = Object.freeze({
    revision: 1,
    gateRuleEpoch: "gate-rules/t5c-cold/1",
    policyContextId: hashCanonicalId("b3:", E.encode("architecture-105-t5c-policy")),
    evaluate: options.evaluatePolicy ?? (() => Object.freeze({ outcome: "allow" as const })),
  });
  const authoring = bindFinalAuthoringCoordinator({
    history: history as never,
    preparation: coordinatedPreparation,
    policy,
    delivery,
  });
  return {
    history,
    adapters,
    style,
    preparation: coordinatedPreparation,
    settle,
    installedChecker,
    openingContext,
    authoring,
    policy,
    delivery,
  };
}

function bindT5cCoordinator(input: Parameters<typeof createProjectAuthoring>[0]) {
  const delivery = input.delivery ?? t5cDeliveryByPreparer.get(input.preparation.preparer);
  return bindFinalAuthoringCoordinator({
    ...input,
    ...(delivery === undefined ? {} : { delivery }),
  });
}

function proxyT5cHistory(
  history: NativeAcceptedProjectHistory,
  commit: AcceptedProjectHistory["commit"],
): NativeAcceptedProjectHistory {
  return new Proxy(history, {
    get(target, property) {
      if (property === "commit") return commit;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function recoverT5cAccepted(harness: Awaited<ReturnType<typeof t5cHarness>>) {
  const accepted = harness.history.accepted();
  if (accepted === null) throw new Error("accepted revision required");
  const installedChecker = t5cCheckerByHistory.get(harness.history);
  if (installedChecker === undefined)
    throw new Error("accepted history has no installed checker owner");
  return harness.preparation.preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: accepted,
      derivationContext: selectedCheckerContext(installedChecker),
    },
    "accepted-facts-missing",
    new AbortController().signal,
  );
}

async function t5cSuccessorRequest(
  history: NativeAcceptedProjectHistory,
  value: number,
  classes?: string,
  nextSource = t3jProjectSource(value, classes),
) {
  const accepted = history.accepted();
  if (accepted === null) throw new Error("accepted revision required");
  const installedChecker = t5cCheckerByHistory.get(history);
  if (installedChecker === undefined)
    throw new Error("accepted history has no installed checker owner");
  const derivationContext = selectedCheckerContext(installedChecker);
  const loaded = await history.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const prior = loaded.material.source.files.find((row) => row.path === "app/main.tsx");
  const next = nextSource.files.find((row) => row.path === "app/main.tsx");
  if (prior === undefined || next === undefined) throw new Error("main source fixture missing");
  return Object.freeze({
    kind: "project-source" as const,
    change: Object.freeze({
      kind: "source-change" as const,
      version: 1 as const,
      basis: Object.freeze({
        revision: 3 as const,
        accepted: Object.freeze({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        }),
        head: Object.freeze({ ...accepted.head }),
        derivationContextId: derivationContext.id,
      }),
      changes: Object.freeze([
        Object.freeze({
          operation: "replace-source-unit" as const,
          path: prior.path,
          expectedContentHash: await sourceContentHash(prior.bytes),
          source: Uint8Array.from(next.bytes),
        }),
      ] as const),
    }),
    derivationContext,
  });
}

function retainedClosureT5cSource(state: "client" | "managed" | "invalid" | "repaired") {
  const retryDeclaration =
    state === "invalid"
      ? "const retryLabel: string = 1;"
      : state === "repaired"
        ? 'const retryLabel = "repaired";'
        : 'const retryLabel = "retry";';
  const main =
    state === "client"
      ? `import { createSignal } from "solid-js";
import "./App.css";
export default function App() {
  const [value, setValue] = createSignal("initial");
  return <button onClick={() => setValue("client")}>{value()}</button>;
}
`
      : `import { action, defineRoutes, useAction, useSubmissions } from "@solidjs/router";
import { createSignal } from "solid-js";
import { Marker } from "./Marker";
import { saveValue } from "./operations";
import "./App.css";
export const save = action(saveValue, "retained-closure-save");
function makeSubmit(context: {
  readonly run: (value: string) => Promise<string>;
  readonly report: (value: string) => void;
}): () => Promise<void> {
  return async () => context.report(await context.run("factory"));
}
export function App() {
  const submissions = useSubmissions(save);
  const run = useAction(save);
  const [message, setMessage] = createSignal("idle");
  const factory = makeSubmit({ run, report: setMessage });
  async function submitRetry() { setMessage(await run("retry-me")); }
  function clearLatest() { submissions.at(-1)?.clear(); }
  if (true) {
    ${retryDeclaration}
    return <main>
      <Marker />
      <button onClick={factory}>Factory submit</button>
      <button onClick={submitRetry}>Submit retry candidate</button>
      <button onClick={async () => {
        await submissions.at(-1)?.retry();
        setMessage(retryLabel + ":done");
      }}>Retry</button>
      <button onClick={clearLatest}>Clear</button>
      <span>{message()}</span>
    </main>;
  }
  return <span />;
}
export const routes = defineRoutes([{ path: "/", component: App }]);
`;
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/App.css",
        kind: "stylesheet" as const,
        bytes: E.encode("main { display: block; }\n"),
      }),
      Object.freeze({ path: "app/main.tsx", kind: "module" as const, bytes: E.encode(main) }),
      ...(state === "client"
        ? []
        : [
            Object.freeze({
              path: "app/Marker.tsx",
              kind: "module" as const,
              bytes: E.encode("export function Marker() { return <span />; }\n"),
            }),
            Object.freeze({
              path: "app/operations.tsx",
              kind: "module" as const,
              bytes: E.encode(
                '"use server"; "use esm"; export async function saveValue(value: string): Promise<string> { return "saved-" + value; }',
              ),
            }),
          ]),
    ]),
  });
}

async function t5cSourceReplacementRequest(
  history: NativeAcceptedProjectHistory,
  nextSource: ReturnType<typeof retainedClosureT5cSource>,
  /** The unselected context the accepted revision's roster was selected from, when not the default. */
  baseContext?: ResolvedDerivationContextV1,
): Promise<FinalProjectAuthoringRequestV1> {
  const accepted = history.accepted();
  if (accepted === null) throw new Error("accepted revision required");
  const installedChecker = t5cCheckerByHistory.get(history);
  if (installedChecker === undefined)
    throw new Error("accepted history has no installed checker owner");
  const loaded = await history.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const delta = await exactCanonicalProjectSourceDelta(
    accepted.sourceManifestId,
    loaded.material.source,
    nextSource,
  );
  const previous = new Map(loaded.material.source.files.map((file) => [file.path, file]));
  const changes: SourceUnitChangeV1[] = await Promise.all(
    delta.mutations.map(async (mutation) => {
      if (mutation.before === null && mutation.after !== null)
        return Object.freeze({
          operation: "create-source-unit" as const,
          path: mutation.path,
          source: mutation.after.bytes,
        });
      const prior = previous.get(mutation.path);
      if (prior === undefined) throw new Error(`accepted source misses ${mutation.path}`);
      const expectedContentHash = await sourceContentHash(prior.bytes);
      return mutation.after === null
        ? Object.freeze({
            operation: "remove-source-unit" as const,
            path: mutation.path,
            expectedContentHash,
          })
        : Object.freeze({
            operation: "replace-source-unit" as const,
            path: mutation.path,
            expectedContentHash,
            source: mutation.after.bytes,
          });
    }),
  );
  const firstChange = changes[0];
  if (firstChange === undefined) throw new Error("source replacement fixture made no change");
  const derivationContext =
    baseContext === undefined
      ? selectedCheckerContext(installedChecker)
      : installedChecker.select(baseContext).context;
  const nonEmptyChanges: readonly [SourceUnitChangeV1, ...SourceUnitChangeV1[]] = Object.freeze([
    firstChange,
    ...changes.slice(1),
  ]);
  return Object.freeze({
    kind: "project-source" as const,
    change: Object.freeze({
      kind: "source-change" as const,
      version: 1 as const,
      basis: Object.freeze({
        revision: 3 as const,
        accepted: Object.freeze({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        }),
        head: accepted.head,
        derivationContextId: derivationContext.id,
      }),
      changes: nonEmptyChanges,
    }),
    derivationContext,
  });
}

describe("acceptance settlement", () => {
  test("bounded retained history keeps exact A-to-B successor identity through refusals and reopen", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t5c-history-cycle-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "t5c-history-cycle-session",
        walEpoch: "t5c-history-cycle-epoch",
        mode: "serving",
      });
      const retained = await t5cHarness(file.history, { productionOwners: true });
      const opening = await retained.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: retained.openingContext,
        }),
        new AbortController().signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await retained.authoring.commit(
        opening.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      if (opened.accepted.deliveryIntentId === undefined)
        throw new Error("opening delivery intent required");
      expect(
        await retained.history.completeDelivery({
          acceptedRevisionId: opened.accepted.acceptedRevisionId,
          acceptedRecordId: opened.accepted.acceptedRecordId,
          deliveryIntentId: opened.accepted.deliveryIntentId,
        }),
      ).toBe(true);

      const refusalPolicy: FinalAuthoringPolicyAuthorityV1 = Object.freeze({
        revision: 1,
        gateRuleEpoch: "gate-rules/t5c-history-refusal/1",
        policyContextId: hashCanonicalId("b3:", E.encode("t5c-history-refusal")),
        evaluate() {
          return Object.freeze({
            outcome: "refuse" as const,
            diagnostics: Object.freeze([
              Object.freeze({
                code: "KST_AUTHORING_COORDINATION_FAILED",
                fault: "system" as const,
                repairId: "report-system-fault",
                params: Object.freeze([]),
              }),
            ] as const),
          });
        },
      });
      const refusalAuthoring = bindT5cCoordinator({
        history: retained.history as never,
        preparation: retained.preparation,
        policy: refusalPolicy,
      });
      const refusalBasis = retained.history.accepted();
      if (refusalBasis === null) throw new Error("opening acceptance required");
      expect(
        await refusalAuthoring.assess(
          await t5cSuccessorRequest(retained.history, 9),
          new AbortController().signal,
        ),
      ).toMatchObject({ kind: "refused" });
      expect(retained.history.accepted()).toMatchObject({
        acceptedRevisionId: refusalBasis.acceptedRevisionId,
        acceptedRecordId: refusalBasis.acceptedRecordId,
        head: refusalBasis.head,
      });

      const rootsByValue = new Map<number, unknown>();
      const identities: Array<{ preparedId: string; assessmentId: string; roots: unknown }> = [];
      for (let index = 0; index < 8; index += 1) {
        const value = index % 2 === 0 ? 2 : 3;
        const request = await t5cSuccessorRequest(retained.history, value);
        const assessed = await retained.authoring.assess(request, new AbortController().signal);
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        expect(assessed.work.preparation[0]?.mode).toBe("warm");
        const handoff = retained.preparation.preparedHandoff(assessed.candidate.prepared);
        if (handoff === undefined) throw new Error("retained prepared handoff required");
        const roots = handoff.facts.roots;
        const priorRoots = rootsByValue.get(value);
        if (priorRoots !== undefined) expect(roots).toEqual(priorRoots);
        else rootsByValue.set(value, roots);
        const accepted = await retained.authoring.commit(
          assessed.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
        if (accepted.accepted.deliveryIntentId !== undefined) {
          expect(
            await retained.history.completeDelivery({
              acceptedRevisionId: accepted.accepted.acceptedRevisionId,
              acceptedRecordId: accepted.accepted.acceptedRecordId,
              deliveryIntentId: accepted.accepted.deliveryIntentId,
            }),
          ).toBe(true);
        }
        identities.push({
          preparedId: assessed.candidate.prepared.preparedId,
          assessmentId: assessed.candidate.gate.assessment.assessmentId,
          roots,
        });
      }
      expect(identities).toHaveLength(8);
      expect(identities[0]!.roots).toEqual(identities[2]!.roots);
      expect(identities[1]!.roots).toEqual(identities[3]!.roots);

      const reopenedFile = openFileAcceptedProjectHistory(root);
      expect(await reopenedFile.history.recover()).toMatchObject({
        kind: "recovered",
        accepted: { acceptedRevisionId: retained.history.accepted()?.acceptedRevisionId },
      });
      const reconstructed = await t5cHarness(reopenedFile.history, { productionOwners: true });
      const recovered = await recoverT5cAccepted(reconstructed);
      expect(recovered.outcome.kind).toBe("recovered");
      const nextRequest = await t5cSuccessorRequest(retained.history, 2);
      const retainedNext = await retained.authoring.assess(
        nextRequest,
        new AbortController().signal,
      );
      const reconstructedNext = await reconstructed.authoring.assess(
        nextRequest,
        new AbortController().signal,
      );
      if (retainedNext.kind !== "ready" || reconstructedNext.kind !== "ready") {
        throw new Error(JSON.stringify({ retainedNext, reconstructedNext }));
      }
      expect(retainedNext.work.preparation[0]?.mode).toBe("warm");
      expect(reconstructedNext.work.preparation[0]?.mode).toBe("warm");
      expect(reconstructedNext.candidate.prepared.preparedId).toBe(
        retainedNext.candidate.prepared.preparedId,
      );
      expect(reconstructedNext.candidate.gate.assessment.assessmentId).toBe(
        retainedNext.candidate.gate.assessment.assessmentId,
      );
      const retainedHandoff = retained.preparation.preparedHandoff(retainedNext.candidate.prepared);
      const reconstructedHandoff = reconstructed.preparation.preparedHandoff(
        reconstructedNext.candidate.prepared,
      );
      expect(reconstructedHandoff?.facts.roots).toEqual(retainedHandoff?.facts.roots);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("cold-recovers production server owners after a retained-closure repair", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-retained-closure-recovery-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "retained-closure-recovery-session",
        walEpoch: "retained-closure-recovery-epoch",
        mode: "serving",
      });
      let latestHandoff: PreparedRevisionHandoffV1 | undefined;
      const first = await t5cHarness(file.history, { productionOwners: true });
      let latestAssessment: Awaited<ReturnType<typeof first.authoring.assess>> | undefined;
      const commit = async (request: Parameters<typeof first.authoring.assess>[0]) => {
        const assessed = await first.authoring.assess(request, new AbortController().signal);
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        latestAssessment = assessed;
        latestHandoff = first.preparation.preparedHandoff(assessed.candidate.prepared);
        const accepted = await first.authoring.commit(
          assessed.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
        if (accepted.accepted.deliveryIntentId !== undefined) {
          expect(
            await first.history.completeDelivery({
              acceptedRevisionId: accepted.accepted.acceptedRevisionId,
              acceptedRecordId: accepted.accepted.acceptedRecordId,
              deliveryIntentId: accepted.accepted.deliveryIntentId,
            }),
          ).toBe(true);
        }
        return accepted;
      };
      await commit(
        Object.freeze({
          kind: "project-opening" as const,
          source: retainedClosureT5cSource("client"),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: first.openingContext,
        }),
      );
      await commit(
        await t5cSourceReplacementRequest(first.history, retainedClosureT5cSource("managed")),
      );
      const invalid = await first.authoring.assess(
        await t5cSourceReplacementRequest(first.history, retainedClosureT5cSource("invalid")),
        new AbortController().signal,
      );
      expect(invalid).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TYPE_ERROR" }] });
      const repaired = await commit(
        await t5cSourceReplacementRequest(first.history, retainedClosureT5cSource("repaired")),
      );
      const repairedHandoff = latestHandoff;
      if (repairedHandoff === undefined) throw new Error("repaired handoff is absent");
      expect(latestAssessment).toMatchObject({
        kind: "ready",
        work: {
          preparation: [
            {
              mode: "warm",
              incrementalOwners: {
                completeSourceRostersScanned: 0,
                completeNfRostersScanned: 0,
                completeCatalogRostersScanned: 0,
              },
            },
          ],
        },
      });
      const reopenedFile = openFileAcceptedProjectHistory(root);
      expect(await reopenedFile.history.recover()).toMatchObject({
        kind: "recovered",
        accepted: { acceptedRevisionId: repaired.accepted.acceptedRevisionId },
      });
      const reopened = await t5cHarness(reopenedFile.history, { productionOwners: true });
      const recovered = await recoverT5cAccepted(reopened);
      if (recovered.outcome.kind !== "recovered") {
        throw new Error(JSON.stringify(recovered.outcome));
      }
      expect(recovered).toMatchObject({
        outcome: { kind: "recovered" },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("invalidates every retained sibling whose accepted context advances", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t5c-siblings-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "t5c-sibling-session",
        walEpoch: "t5c-sibling-epoch",
        mode: "serving",
      });
      const first = await t5cHarness(file.history);
      const second = await t5cHarness(file.history);
      const ownerByRevision = new WeakMap<object, typeof first.preparation>();
      const preparations = [first.preparation, second.preparation] as const;
      let nextPreparation = 0;
      const preparation = Object.freeze({
        preparer: Object.freeze({
          async prepare(...args: Parameters<typeof first.preparation.preparer.prepare>) {
            const owner = preparations[nextPreparation++ % preparations.length]!;
            const result = await owner.preparer.prepare(...args);
            if (result.outcome.kind === "prepared") {
              ownerByRevision.set(result.outcome.revision, owner);
            }
            return result;
          },
          recover: first.preparation.preparer.recover.bind(first.preparation.preparer),
        }),
        settlement: Object.freeze({
          settle(
            revision: Parameters<typeof first.preparation.settlement.settle>[0],
            result: Parameters<typeof first.preparation.settlement.settle>[1],
          ) {
            const owner = ownerByRevision.get(revision);
            if (owner === undefined) throw new TypeError("prepared sibling owner is absent");
            return owner.settlement.settle(revision, result);
          },
          keepAsBasis: async () => false,
        }),
        preparedHandoff(revision: Parameters<typeof first.preparation.preparedHandoff>[0]) {
          return ownerByRevision.get(revision)?.preparedHandoff(revision);
        },
        authoredSiteAttempt(
          revision: Parameters<typeof first.preparation.authoredSiteAttempt>[0],
          occurrence: Parameters<typeof first.preparation.authoredSiteAttempt>[1],
        ) {
          return ownerByRevision.get(revision)?.authoredSiteAttempt(revision, occurrence);
        },
        acceptedInspection: first.preparation.acceptedInspection.bind(first.preparation),
        draftDerivedFiles: first.preparation.draftDerivedFiles.bind(first.preparation),
        settleAcceptedRetention: () => {
          first.preparation.settleAcceptedRetention();
          second.preparation.settleAcceptedRetention();
        },
        acceptedAttachmentSupport: first.preparation.acceptedAttachmentSupport.bind(
          first.preparation,
        ),
        flushAnalysisSnapshot: first.preparation.flushAnalysisSnapshot.bind(first.preparation),
        holdAnalysisSnapshot: first.preparation.holdAnalysisSnapshot.bind(first.preparation),
        openAcceptedChecker: first.preparation.openAcceptedChecker.bind(first.preparation),
        materializeServerAnalysisParts: first.preparation.materializeServerAnalysisParts.bind(
          first.preparation,
        ),
      });
      const authoring = bindT5cCoordinator({
        history: file.history,
        preparation,
        policy: first.policy,
        delivery: Object.freeze({
          build(input: Parameters<FinalProjectDeliveryBuilderV1["build"]>[0]) {
            const owner = ownerByRevision.get(input.prepared);
            if (owner === first.preparation) return first.delivery.build(input);
            if (owner === second.preparation) return second.delivery.build(input);
            throw new TypeError("prepared delivery owner is absent");
          },
          artifacts(input: Parameters<FinalProjectDeliveryBuilderV1["artifacts"]>[0]) {
            const owner = ownerByRevision.get(input.prepared);
            if (owner === first.preparation) return first.delivery.artifacts(input);
            if (owner === second.preparation) return second.delivery.artifacts(input);
            throw new TypeError("prepared delivery owner is absent");
          },
        }),
      });
      const opening = (value: number) =>
        Object.freeze({
          kind: "project-opening" as const,
          source: t3jProjectSource(value),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: first.openingContext,
        });
      const retained = await authoring.assess(opening(1), new AbortController().signal);
      const selected = await authoring.assess(opening(1), new AbortController().signal);
      if (retained.kind !== "ready" || selected.kind !== "ready") {
        throw new Error(JSON.stringify({ retained, selected }));
      }
      expect(first.settle).not.toHaveBeenCalled();
      expect(second.settle).not.toHaveBeenCalled();

      const committed = await authoring.commit(
        selected.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
      expect(second.settle).toHaveBeenCalledTimes(1);
      expect(second.settle.mock.calls[0]?.[1]).toMatchObject({ kind: "committed" });
      expect(first.settle).toHaveBeenCalledTimes(1);
      expect(first.settle.mock.calls[0]?.[1]).toMatchObject({ kind: "not-committed" });
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, retained.candidate),
      ).resolves.toMatchObject({ kind: "absent" });
      await expect(
        authoring.commit(retained.candidate, undefined, new AbortController().signal, "agent"),
      ).resolves.toMatchObject({ kind: "refused", reason: "preparation-changed" });
      await expect(disposeProjectAuthoringAttemptsV1(authoring)).resolves.toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("admits opening and successor through filesystem history, then cold-recovers without compiler state", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t5c-cold-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "t5c-session",
        walEpoch: "t5c-epoch",
        mode: "serving",
      });
      let commitCalls = 0;
      const serialHistory = new Proxy(file.history, {
        get(target, property) {
          if (property === "commit") {
            return async (...args: Parameters<AcceptedProjectHistory["commit"]>) => {
              commitCalls += 1;
              return target.commit(...args);
            };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const first = await t5cHarness(serialHistory);
      const openingRequest = Object.freeze({
        kind: "project-opening" as const,
        source: t3jProjectSource(),
        assets: Object.freeze({
          revision: 1 as const,
          assets: Object.freeze([Object.freeze({ path: "public/pixel.png", bytes: PNG })]),
        }),
        derivationContext: first.openingContext,
      });
      const opening = await first.authoring.assess(openingRequest, new AbortController().signal);
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      expect(opening.kind).toBe("ready");
      expect(opening.work.stylePublication).toEqual([]);
      expect(first.settle).not.toHaveBeenCalled();
      expect(opening.candidate).not.toHaveProperty("settlement");
      expect(opening.candidate).not.toHaveProperty("compiler");
      const opened = await first.authoring.commit(
        opening.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      if (opened.accepted.deliveryIntentId === undefined)
        throw new Error("opening delivery intent required");
      expect(
        await first.history.completeDelivery({
          acceptedRevisionId: opened.accepted.acceptedRevisionId,
          acceptedRecordId: opened.accepted.acceptedRecordId,
          deliveryIntentId: opened.accepted.deliveryIntentId,
        }),
      ).toBe(true);
      expect(opened.kind).toBe("accepted");
      expect(opened.work.stylePublication).toHaveLength(8);
      expect(
        opened.work.stylePublication.reduce(
          (count, item) =>
            count +
            Object.entries(item)
              .filter(([key]) => key.startsWith("styleObjects"))
              .reduce((sum, [, value]) => sum + value, 0),
          0,
        ),
      ).toBe(8);
      expect(first.style.promoteFrontier).toHaveBeenCalledTimes(1);
      expect(first.settle).toHaveBeenCalledTimes(1);
      expect(first.settle.mock.calls[0]?.[1]).toMatchObject({ kind: "committed" });
      expect(
        (await first.authoring.assess(openingRequest, new AbortController().signal)).kind,
      ).toBe("stale");
      expect(
        await first.authoring.commit(
          opening.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        ),
      ).toMatchObject({ kind: "refused", reason: "preparation-changed" });
      expect(first.settle).toHaveBeenCalledTimes(1);

      const successorRequest = await t5cSuccessorRequest(first.history, 2);
      const successor = await first.authoring.assess(
        successorRequest,
        new AbortController().signal,
      );
      expect(successor.kind).toBe("ready");
      if (successor.kind !== "ready") throw new Error(JSON.stringify(successor));
      expect(successor.work.preparation).toHaveLength(1);
      expect(successor.work.preparation[0]?.mode).toBe("warm");
      const successorHandoff = first.preparation.preparedHandoff(successor.candidate.prepared);
      expect(successorHandoff).toMatchObject({
        style: { material: { accumulator: { candidates: ["grid", "p-4"] } } },
      });
      await expect(
        abandonProjectAuthoringAttemptV1(first.authoring, successor.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      const parallel = await first.authoring.assess(
        await t5cSuccessorRequest(first.history, 9, "p-4 mt-2"),
        new AbortController().signal,
      );
      if (parallel.kind !== "ready") throw new Error(JSON.stringify(parallel));
      expect(first.settle).toHaveBeenCalledTimes(2);
      const advanced = await first.authoring.commit(
        parallel.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      expect(advanced.kind).toBe("accepted");
      if (advanced.kind !== "accepted") throw new Error(JSON.stringify(advanced));
      if (advanced.accepted.deliveryIntentId === undefined)
        throw new Error("successor delivery intent required");
      expect(
        await first.history.completeDelivery({
          acceptedRevisionId: advanced.accepted.acceptedRevisionId,
          acceptedRecordId: advanced.accepted.acceptedRecordId,
          deliveryIntentId: advanced.accepted.deliveryIntentId,
        }),
      ).toBe(true);
      expect(commitCalls).toBe(2);
      expect(first.settle).toHaveBeenCalledTimes(3);
      expect(first.settle.mock.calls[1]?.[1]).toMatchObject({ kind: "not-committed" });
      expect(first.settle.mock.calls[2]?.[1]).toMatchObject({ kind: "committed" });
      expect(first.style.promoteFrontier).toHaveBeenCalledTimes(2);
      expect(
        await first.authoring.assess(successorRequest, new AbortController().signal),
      ).toMatchObject({ kind: "stale", stage: "basis" });
      expect(first.settle).toHaveBeenCalledTimes(3);

      const repeatedRequest = await t5cSuccessorRequest(first.history, 3);
      const repeated = await first.authoring.assess(repeatedRequest, new AbortController().signal);
      if (repeated.kind !== "ready") throw new Error(JSON.stringify(repeated));
      expect(repeated.work.preparation[0]?.mode).toBe("warm");
      const repeatedAccepted = await first.authoring.commit(
        repeated.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (repeatedAccepted.kind !== "accepted") throw new Error(JSON.stringify(repeatedAccepted));
      expect(repeatedAccepted.work.preparation).toEqual([]);
      expect(repeatedAccepted.work.gate).toEqual([]);
      expect(repeatedAccepted.work.history.filter((row) => row.phase === "occurrence")).toEqual([]);
      expect(repeatedAccepted.work.stylePublication).toHaveLength(8);
      expect(first.settle).toHaveBeenCalledTimes(4);

      const reopenedFile = openFileAcceptedProjectHistory(root);
      const reopenedRecovery = await reopenedFile.history.recover();
      expect(reopenedRecovery).toMatchObject({
        kind: "recovered",
        accepted: { acceptedRevisionId: repeatedAccepted.accepted.acceptedRevisionId },
      });
      expect(reopenedFile.history.accepted()?.acceptedRevisionId).toBe(
        repeatedAccepted.accepted.acceptedRevisionId,
      );
      const reopened = await t5cHarness(reopenedFile.history);
      const retained = await reopened.history.loadAcceptedRevision({
        acceptedRevisionId: repeatedAccepted.accepted.acceptedRevisionId,
        acceptedRecordId: repeatedAccepted.accepted.acceptedRecordId,
      });
      expect(retained.kind).toBe("loaded");
      if (retained.kind !== "loaded") throw new Error(JSON.stringify(retained));
      expect(retained.material.assets.assets.map((asset) => asset.path)).toEqual([
        "public/pixel.png",
      ]);
      expect(retained.material.stylePublication?.objects).toHaveLength(8);
      const initialAcceptedRecovery = await recoverT5cAccepted(reopened);
      expect(initialAcceptedRecovery.outcome.kind).toBe("recovered");
      expect(initialAcceptedRecovery.work.installedChecker?.startups ?? []).toEqual([]);
      const repeatedAcceptedRecovery = await recoverT5cAccepted(reopened);
      expect(repeatedAcceptedRecovery.outcome.kind).toBe("recovered");
      expect(repeatedAcceptedRecovery.work.installedChecker?.startups ?? []).toEqual([]);
      const disposableRequest = await t5cSuccessorRequest(reopened.history, 4, "mb-2 p-4");
      const discardedBeforeAbandonment = reopened.style.discardFrontier.mock.calls.length;
      const disposable = await reopened.authoring.assess(
        disposableRequest,
        new AbortController().signal,
      );
      if (disposable.kind !== "ready") throw new Error(JSON.stringify(disposable));
      expect(reopened.settle).not.toHaveBeenCalled();
      expect(reopened.style.discardFrontier).toHaveBeenCalledTimes(discardedBeforeAbandonment);
      await expect(
        abandonProjectAuthoringAttemptV1(reopened.authoring, disposable.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      expect(reopened.settle).toHaveBeenCalledTimes(1);
      expect(reopened.style.discardFrontier).toHaveBeenCalledTimes(discardedBeforeAbandonment + 1);

      const confirmationPolicy: FinalAuthoringPolicyAuthorityV1 = Object.freeze({
        revision: 1,
        gateRuleEpoch: "gate-rules/t5c-cold/1",
        policyContextId: hashCanonicalId("b3:", E.encode("architecture-105-t5c-confirmation")),
        evaluate() {
          return Object.freeze({
            outcome: "confirmation-required" as const,
            reasons: Object.freeze(["approve-t5c-cold-change"] as const),
          });
        },
      });
      const confirmationAuthoring = bindT5cCoordinator({
        history: reopened.history as never,
        preparation: reopened.preparation,
        policy: confirmationPolicy,
      });
      const discardedBeforeConfirmation = reopened.style.discardFrontier.mock.calls.length;
      const confirmation = await confirmationAuthoring.assess(
        disposableRequest,
        new AbortController().signal,
      );
      expect(confirmation.kind).toBe("confirmation-required");
      if (confirmation.kind !== "confirmation-required") {
        throw new Error(JSON.stringify(confirmation));
      }
      expect(reopened.style.discardFrontier).toHaveBeenCalledTimes(discardedBeforeConfirmation);
      const missingConfirmation = await confirmationAuthoring.commit(
        confirmation.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      expect(missingConfirmation).toMatchObject({
        kind: "refused",
        reason: "missing-confirmation",
        work: {
          preparation: [],
          gate: [],
          settlement: [{ outcome: "settled" }],
        },
      });
      const discardedBeforeMismatch = reopened.style.discardFrontier.mock.calls.length;
      const secondConfirmation = await confirmationAuthoring.assess(
        disposableRequest,
        new AbortController().signal,
      );
      if (secondConfirmation.kind !== "confirmation-required") {
        throw new Error(JSON.stringify(secondConfirmation));
      }
      expect(
        await confirmationAuthoring.commit(
          secondConfirmation.candidate,
          {
            assessmentId: hashCanonicalId("aa2_b3:", E.encode("different-assessment")),
            confirmationId: "confirmation:t5c",
          },
          new AbortController().signal,
          "agent",
        ),
      ).toMatchObject({
        kind: "refused",
        reason: "confirmation-mismatch",
      });
      expect(reopened.settle).toHaveBeenCalledTimes(3);
      expect(reopened.settle.mock.calls[2]?.[1]).toMatchObject({ kind: "not-committed" });
      expect(reopened.style.discardFrontier).toHaveBeenCalledTimes(discardedBeforeMismatch + 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("settles every prepared terminal exactly once through the final FIFO coordinator", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t5c-terminals-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "t5c-terminal-session",
        walEpoch: "t5c-terminal-epoch",
        mode: "serving",
      });
      const harness = await t5cHarness(file.history);
      const opening = await harness.authoring.assess(
        {
          kind: "project-opening",
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: harness.openingContext,
        },
        new AbortController().signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      expect(opening.work.preparation).toHaveLength(1);
      expect(opening.work.gate).toHaveLength(1);
      expect(opening.work.history.filter((row) => row.phase === "occurrence")).toHaveLength(1);
      const opened = await harness.authoring.commit(
        opening.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      expect(opened.work.preparation).toEqual([]);
      expect(opened.work.gate).toEqual([]);
      expect(opened.work.history.filter((row) => row.phase === "occurrence")).toEqual([]);
      if (opened.accepted.deliveryIntentId === undefined)
        throw new Error("opening delivery intent required");
      expect(
        await harness.history.completeDelivery({
          acceptedRevisionId: opened.accepted.acceptedRevisionId,
          acceptedRecordId: opened.accepted.acceptedRecordId,
          deliveryIntentId: opened.accepted.deliveryIntentId,
        }),
      ).toBe(true);

      const refusalPolicy: FinalAuthoringPolicyAuthorityV1 = Object.freeze({
        revision: 1,
        gateRuleEpoch: "gate-rules/t5c-refusal/1",
        policyContextId: hashCanonicalId("b3:", E.encode("t5c-policy-refusal")),
        evaluate() {
          return Object.freeze({
            outcome: "refuse" as const,
            diagnostics: Object.freeze([
              Object.freeze({
                code: "KST_AUTHORING_COORDINATION_FAILED",
                fault: "system" as const,
                repairId: "report-system-fault",
                params: Object.freeze([]),
              }),
            ] as const),
          });
        },
      });
      const refusalAuthoring = bindT5cCoordinator({
        history: harness.history as never,
        preparation: harness.preparation,
        policy: refusalPolicy,
      });
      let settlements = harness.settle.mock.calls.length;
      let discards = harness.style.discardFrontier.mock.calls.length;
      expect(
        await refusalAuthoring.assess(
          await t5cSuccessorRequest(harness.history, 10, "mt-2 p-4"),
          new AbortController().signal,
        ),
      ).toMatchObject({ kind: "refused" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);
      expect(harness.style.discardFrontier).toHaveBeenCalledTimes(discards + 1);

      const gateTerminal = async (
        value: number,
        classes: string,
        gate: Parameters<typeof createProjectAuthoring>[0]["gate"],
        expected: "cancelled" | "held",
      ) => {
        const authoring = bindT5cCoordinator({
          history: harness.history as never,
          preparation: harness.preparation,
          policy: harness.policy,
          gate,
        });
        settlements = harness.settle.mock.calls.length;
        discards = harness.style.discardFrontier.mock.calls.length;
        expect(
          await authoring.assess(
            await t5cSuccessorRequest(harness.history, value, classes),
            new AbortController().signal,
          ),
        ).toMatchObject({ kind: expected, stage: "gate" });
        expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);
        expect(harness.style.discardFrontier).toHaveBeenCalledTimes(discards + 1);
      };
      await gateTerminal(
        11,
        "mb-2 p-4",
        Object.freeze({
          async assess() {
            return gateAssessmentAttempt({ kind: "cancelled", work: zeroGateWorkReport() });
          },
        }),
        "cancelled",
      );
      await gateTerminal(
        12,
        "mx-2 p-4",
        Object.freeze({
          async assess() {
            throw new Error("expected T5C gate throw");
          },
        }),
        "held",
      );
      await gateTerminal(
        13,
        "my-2 p-4",
        Object.freeze({
          async assess() {
            return gateAssessmentAttempt({
              kind: "held",
              diagnostics: [
                {
                  code: "KST_AUTHORING_COORDINATION_FAILED",
                  fault: "system",
                  repairId: "report-system-fault",
                  params: [],
                },
              ],
              repairs: [{ id: "report-system-fault", params: [] }],
              work: zeroGateWorkReport(),
            });
          },
        }),
        "held",
      );

      const throwingPrepare = vi.fn(async () => {
        throw new Error("expected T5C preparer throw");
      });
      const throwingPreparerAuthoring = bindT5cCoordinator({
        history: harness.history as never,
        preparation: Object.freeze({
          ...harness.preparation,
          preparer: Object.freeze({
            prepare: throwingPrepare,
            recover: harness.preparation.preparer.recover.bind(harness.preparation.preparer),
          }),
        }),
        policy: harness.policy,
      });
      settlements = harness.settle.mock.calls.length;
      discards = harness.style.discardFrontier.mock.calls.length;
      expect(
        await throwingPreparerAuthoring.assess(
          await t5cSuccessorRequest(harness.history, 14, "gap-2 p-4"),
          new AbortController().signal,
        ),
      ).toMatchObject({ kind: "held", stage: "preparation" });
      expect(throwingPrepare).toHaveBeenCalledTimes(1);
      expect(harness.settle).toHaveBeenCalledTimes(settlements);
      expect(harness.style.discardFrontier).toHaveBeenCalledTimes(discards);

      const historyTerminal = async (
        value: number,
        classes: string,
        commit: AcceptedProjectHistory["commit"],
      ) => {
        const history = proxyT5cHistory(harness.history, commit);
        const authoring = bindT5cCoordinator({
          history: history as never,
          preparation: harness.preparation,
          policy: harness.policy,
        });
        const assessed = await authoring.assess(
          await t5cSuccessorRequest(harness.history, value, classes),
          new AbortController().signal,
        );
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        settlements = harness.settle.mock.calls.length;
        discards = harness.style.discardFrontier.mock.calls.length;
        const result = await authoring.commit(
          assessed.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        expect(result).toMatchObject({ kind: "held", stage: "commit" });
        expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);
        expect(harness.settle.mock.calls.at(-1)?.[1]).toMatchObject({ kind: "not-committed" });
        expect(harness.style.discardFrontier).toHaveBeenCalledTimes(discards + 1);
      };
      await historyTerminal(15, "flex p-4", async () => {
        throw new Error("expected T5C history throw");
      });
      await historyTerminal(16, "block p-4", async () => ({
        kind: "held" as const,
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED" as const,
            fault: "system" as const,
            repair: { id: "report-system-fault", params: {} },
          },
        ],
        work: EMPTY_T5C_HISTORY_WORK,
      }));

      const currentBeforeStale = harness.history.accepted();
      if (currentBeforeStale === null) throw new Error("accepted basis required");
      let moveHead = false;
      const staleHistory = new Proxy(harness.history, {
        get(target, property) {
          if (property === "accepted")
            return () =>
              moveHead
                ? Object.freeze({
                    ...currentBeforeStale,
                    head: Object.freeze({
                      ...currentBeforeStale.head,
                      seq: currentBeforeStale.head.seq + 1,
                    }),
                  })
                : target.accepted();
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const staleAuthoring = bindT5cCoordinator({
        history: staleHistory as never,
        preparation: harness.preparation,
        policy: harness.policy,
      });
      const staleCandidate = await staleAuthoring.assess(
        await t5cSuccessorRequest(harness.history, 18, "relative p-4"),
        new AbortController().signal,
      );
      if (staleCandidate.kind !== "ready") throw new Error(JSON.stringify(staleCandidate));
      moveHead = true;
      settlements = harness.settle.mock.calls.length;
      await expect(
        staleAuthoring.commit(
          staleCandidate.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        ),
      ).resolves.toMatchObject({ kind: "stale", stage: "basis" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);

      const fifoCandidateAttempt = await harness.authoring.assess(
        await t5cSuccessorRequest(harness.history, 19, "relative p-4"),
        new AbortController().signal,
      );
      if (fifoCandidateAttempt.kind !== "ready") {
        throw new Error(JSON.stringify(fifoCandidateAttempt));
      }
      const preparationDiagnostic = Object.freeze({
        code: "KST_INTERNAL_FAULT" as const,
        fault: "system" as const,
        message: "expected preparation terminal",
        repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({}) }),
      });
      const preparationTerminal = async (
        outcome: PreparationOutcome,
        expected: Readonly<Record<string, unknown>>,
      ) => {
        const prepare = vi.fn(async () =>
          Object.freeze({
            outcome,
            work: fifoCandidateAttempt.candidate.work.preparation[0]!,
          }),
        );
        const authoring = bindT5cCoordinator({
          history: harness.history as never,
          preparation: Object.freeze({
            ...harness.preparation,
            preparer: Object.freeze({
              prepare,
              recover: harness.preparation.preparer.recover.bind(harness.preparation.preparer),
            }),
          }),
          policy: harness.policy,
        });
        settlements = harness.settle.mock.calls.length;
        expect(
          await authoring.assess(
            await t5cSuccessorRequest(harness.history, 19, "sticky p-4"),
            new AbortController().signal,
          ),
        ).toMatchObject(expected);
        expect(
          await authoring.commit(
            fifoCandidateAttempt.candidate,
            undefined,
            new AbortController().signal,
            "agent",
          ),
        ).toMatchObject({ kind: "refused", reason: "preparation-changed" });
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(harness.settle).toHaveBeenCalledTimes(settlements);
      };
      await preparationTerminal(
        Object.freeze({
          kind: "refused",
          diagnostics: Object.freeze([preparationDiagnostic] as const),
        }),
        { kind: "refused", stage: "preparation", diagnostics: [preparationDiagnostic] },
      );
      await preparationTerminal(
        Object.freeze({
          kind: "held",
          diagnostics: Object.freeze([preparationDiagnostic] as const),
          repairs: Object.freeze([]),
        }),
        {
          kind: "held",
          stage: "preparation",
          diagnostics: [preparationDiagnostic],
          repairs: [],
        },
      );
      await preparationTerminal(
        Object.freeze({
          kind: "stale",
          repair: Object.freeze({ kind: "refresh-project-snapshot" as const }),
        }),
        {
          kind: "stale",
          stage: "preparation",
          repair: { kind: "refresh-project-snapshot" },
        },
      );
      const fifoTerminal = async (
        authoring: Awaited<ReturnType<typeof bindT5cCoordinator>>,
        _expected: Readonly<Record<string, unknown>>,
      ) => {
        settlements = harness.settle.mock.calls.length;
        const result = await authoring.commit(
          fifoCandidateAttempt.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        expect(result).toMatchObject({ kind: "refused", reason: "preparation-changed" });
        expect(result.work.settlement).toEqual([]);
        expect(harness.settle).toHaveBeenCalledTimes(settlements);
      };
      const projectionHeldHistory = new Proxy(harness.history, {
        get(target, property) {
          if (property === "projectOccurrence")
            return async () => ({
              kind: "held" as const,
              diagnostics: [
                {
                  code: "KST_HISTORY_INTEGRITY_FAILED" as const,
                  fault: "system" as const,
                  repair: { id: "report-system-fault", params: {} },
                },
              ] as const,
              work: EMPTY_T5C_HISTORY_WORK,
            });
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await fifoTerminal(
        bindT5cCoordinator({
          history: projectionHeldHistory as never,
          preparation: harness.preparation,
          policy: harness.policy,
        }),
        { kind: "held", stage: "projection", diagnostics: expect.any(Array) },
      );
      const fifoGate = async (
        attempt: ReturnType<typeof gateAssessmentAttempt>,
        expected: Readonly<Record<string, unknown>>,
      ) =>
        fifoTerminal(
          bindT5cCoordinator({
            history: harness.history as never,
            preparation: harness.preparation,
            policy: harness.policy,
            gate: Object.freeze({
              async assess() {
                return attempt;
              },
            }) as never,
          }),
          expected,
        );
      await fifoGate(
        gateAssessmentAttempt({
          kind: "stale",
          repair: { id: "refresh-gate-assessment", params: [] },
          work: zeroGateWorkReport(),
        }),
        { kind: "stale", stage: "gate", repair: { id: "refresh-gate-assessment" } },
      );
      await fifoGate(
        gateAssessmentAttempt({
          kind: "cancelled",
          work: zeroGateWorkReport(),
        }),
        { kind: "cancelled", stage: "gate" },
      );
      await fifoGate(
        gateAssessmentAttempt({
          kind: "held",
          diagnostics: [
            {
              code: "KST_AUTHORING_COORDINATION_FAILED",
              fault: "system",
              repairId: "report-system-fault",
              params: [],
            },
          ],
          repairs: [{ id: "report-system-fault", params: [] }],
          work: zeroGateWorkReport(),
        }),
        { kind: "held", stage: "gate", diagnostics: expect.any(Array) },
      );
      await fifoTerminal(
        bindT5cCoordinator({
          history: harness.history as never,
          preparation: harness.preparation,
          policy: harness.policy,
          gate: Object.freeze({
            async assess() {
              throw new Error("expected FIFO gate throw");
            },
          }),
        }),
        { kind: "held", stage: "gate", diagnostics: expect.any(Array) },
      );
      await fifoTerminal(
        bindT5cCoordinator({
          history: harness.history as never,
          preparation: harness.preparation,
          policy: harness.policy,
          delivery: Object.freeze({
            build() {
              throw new Error("expected FIFO publication throw");
            },
            artifacts() {
              return Object.freeze([]);
            },
          }),
        }),
        { kind: "held", stage: "publication", diagnostics: expect.any(Array) },
      );

      settlements = harness.settle.mock.calls.length;
      const forgedCandidate = Object.freeze({ ...fifoCandidateAttempt.candidate });
      await expect(
        harness.authoring.commit(forgedCandidate, undefined, new AbortController().signal, "agent"),
      ).resolves.toMatchObject({ kind: "refused", reason: "preparation-changed" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements);
      await expect(
        abandonProjectAuthoringAttemptV1(harness.authoring, fifoCandidateAttempt.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);
      await expect(
        abandonProjectAuthoringAttemptV1(harness.authoring, fifoCandidateAttempt.candidate),
      ).resolves.toMatchObject({ kind: "absent" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);

      const disposalAuthoring = bindT5cCoordinator({
        history: harness.history as never,
        preparation: harness.preparation,
        policy: harness.policy,
      });
      const disposableOne = await disposalAuthoring.assess(
        await t5cSuccessorRequest(harness.history, 20, "left-2 p-4"),
        new AbortController().signal,
      );
      if (disposableOne.kind !== "ready") throw new Error("disposal candidate required");
      settlements = harness.settle.mock.calls.length;
      await expect(disposeProjectAuthoringAttemptsV1(disposalAuthoring)).resolves.toMatchObject([
        { kind: "released" },
      ]);
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);
      await expect(disposeProjectAuthoringAttemptsV1(disposalAuthoring)).resolves.toEqual([]);
      await expect(
        disposalAuthoring.commit(
          disposableOne.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        ),
      ).resolves.toMatchObject({ kind: "refused", reason: "preparation-changed" });
      await expect(
        disposalAuthoring.assess(
          await t5cSuccessorRequest(harness.history, 21, "right-2 p-4"),
          new AbortController().signal,
        ),
      ).resolves.toMatchObject({ kind: "held", stage: "basis" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);

      let enteredRace!: () => void;
      let releaseRace!: () => void;
      const raceEntered = new Promise<void>((resolve) => {
        enteredRace = resolve;
      });
      const raceBlocked = new Promise<void>((resolve) => {
        releaseRace = resolve;
      });
      const racingPrepare = vi.fn(
        async (...args: Parameters<typeof harness.preparation.preparer.prepare>) => {
          const result = await harness.preparation.preparer.prepare(...args);
          enteredRace();
          await raceBlocked;
          return result;
        },
      );
      const racingAuthoring = bindT5cCoordinator({
        history: harness.history as never,
        preparation: Object.freeze({
          ...harness.preparation,
          preparer: Object.freeze({
            prepare: racingPrepare,
            recover: harness.preparation.preparer.recover.bind(harness.preparation.preparer),
          }),
        }),
        policy: harness.policy,
      });
      settlements = harness.settle.mock.calls.length;
      const racingAssessment = racingAuthoring.assess(
        await t5cSuccessorRequest(harness.history, 21, "right-2 p-4"),
        new AbortController().signal,
      );
      await raceEntered;
      await expect(disposeProjectAuthoringAttemptsV1(racingAuthoring)).resolves.toEqual([]);
      releaseRace();
      await expect(racingAssessment).resolves.toMatchObject({ kind: "held", stage: "settlement" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);
      await expect(disposeProjectAuthoringAttemptsV1(racingAuthoring)).resolves.toEqual([]);

      const cancellationAuthoring = bindT5cCoordinator({
        history: harness.history as never,
        preparation: harness.preparation,
        policy: harness.policy,
      });
      const cancelledCandidate = await cancellationAuthoring.assess(
        await t5cSuccessorRequest(harness.history, 22, "top-2 p-4"),
        new AbortController().signal,
      );
      if (cancelledCandidate.kind !== "ready") throw new Error(JSON.stringify(cancelledCandidate));
      const cancelledSignal = new AbortController();
      cancelledSignal.abort();
      settlements = harness.settle.mock.calls.length;
      await expect(
        cancellationAuthoring.commit(
          cancelledCandidate.candidate,
          undefined,
          cancelledSignal.signal,
          "agent",
        ),
      ).resolves.toMatchObject({ kind: "cancelled", stage: "basis" });
      expect(harness.settle).toHaveBeenCalledTimes(settlements + 1);

      const failingSettlement = vi.fn(
        async (
          prepared: Parameters<typeof harness.preparation.settlement.settle>[0],
          result: Parameters<typeof harness.preparation.settlement.settle>[1],
        ) => {
          const settled = await harness.preparation.settlement.settle(prepared, result);
          return {
            kind: "held" as const,
            diagnostics: [
              {
                code: "KST_AUTHORING_COORDINATION_FAILED" as const,
                fault: "system" as const,
                message: "expected T5C settlement failure",
                repair: { id: "report-system-fault", params: {} },
              },
            ] as const,
            work: settled.work,
          };
        },
      );
      const settlementAuthoring = bindT5cCoordinator({
        history: harness.history as never,
        preparation: Object.freeze({
          ...harness.preparation,
          settlement: Object.freeze({
            settle: failingSettlement,
            keepAsBasis: harness.preparation.settlement.keepAsBasis,
          }),
        }),
        policy: harness.policy,
      });
      settlements = harness.settle.mock.calls.length;
      discards = harness.style.discardFrontier.mock.calls.length;
      const settlementCandidate = await settlementAuthoring.assess(
        await t5cSuccessorRequest(harness.history, 17, "inline p-4"),
        new AbortController().signal,
      );
      expect(settlementCandidate).toMatchObject({ kind: "ready" });
      if (settlementCandidate.kind !== "ready")
        throw new Error(JSON.stringify(settlementCandidate));
      expect(failingSettlement).not.toHaveBeenCalled();
      expect(harness.settle).toHaveBeenCalledTimes(settlements);
      expect(harness.style.discardFrontier).toHaveBeenCalledTimes(discards);
      const postcommit = await settlementAuthoring.commit(
        settlementCandidate.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      expect(postcommit).toMatchObject({
        kind: "held-after-commit",
        stage: "settlement",
        accepted: { kind: "accepted" },
        work: { settlement: [{ outcome: "held" }] },
      });
      if (postcommit.kind !== "held-after-commit") throw new Error(JSON.stringify(postcommit));
      expect(harness.history.accepted()?.acceptedRevisionId).toBe(
        postcommit.accepted.accepted.acceptedRevisionId,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  // The coordinator answers with history's record and does not compare it with its own: history is
  // the record's only writer and binds it to the projected occurrence. This holds that contract.
  test("history's committed record equals the record derived from the projection", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t5c-record-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "t5c-record-session",
        walEpoch: "t5c-record-epoch",
        mode: "serving",
      });
      const requests: Parameters<AcceptedProjectHistory["commit"]>[0][] = [];
      const history = proxyT5cHistory(file.history, async (request, signal) => {
        requests.push(request);
        return file.history.commit(request, signal);
      });
      const harness = await t5cHarness(history);
      const projected = (request: Parameters<AcceptedProjectHistory["commit"]>[0]) => {
        const { occurrence, prepared } = request;
        const sites = acceptedAuthoredSitePublicationFromAttemptV1(
          request.authoredSiteAttempt,
          prepared,
          occurrence,
        ) as
          | { readonly kind: "opening" }
          | {
              readonly kind: "successor";
              readonly correspondence: { readonly correspondenceId: `pci1_b3:${string}` };
              readonly retainedEvidence: readonly {
                readonly witness: { readonly witnessId: `aslw1_b3:${string}` };
              }[];
            };
        return acceptedProjectRevisionV3({
          revision: 3,
          admissionConfiguration: prepared.admissionConfiguration,
          acceptedRevisionId: occurrence.acceptedRevisionId,
          head: occurrence.head,
          sourceManifestId: occurrence.sourceManifestId,
          projectAssetManifestId: occurrence.projectAssetManifestId,
          derivedManifestId: prepared.derivedManifest.manifestId,
          normalizedProjectRevisionId: occurrence.normalizedProjectRevisionId,
          derivationAuthority: {
            kind: "derivation-context",
            derivationContextId: prepared.derivationContextId,
          },
          admission: request.admission,
          authoredSites: {
            rosterId: request.authoredSiteAttempt.target.rosterId,
            ...(sites.kind === "successor"
              ? { correspondenceId: sites.correspondence.correspondenceId }
              : {}),
            lineageWitnessIds:
              sites.kind === "successor"
                ? sites.retainedEvidence.map((row) => row.witness.witnessId).sort()
                : [],
          },
          ...(prepared.ecosystem === undefined ? {} : { ecosystem: prepared.ecosystem }),
          ...request.artifactAuthority,
          ...(request.stylePublication === undefined
            ? {}
            : {
                styleRoot: {
                  kind: "accepted-style-state" as const,
                  acceptedStyleStateId: request.stylePublication.acceptedStyleStateId,
                },
              }),
          ...(request.deliveryIntent === undefined
            ? {}
            : { deliveryIntentId: request.deliveryIntent.intentId }),
        });
      };
      const commitAndCompare = async (request: FinalProjectAuthoringRequestV1) => {
        const assessed = await harness.authoring.assess(request, new AbortController().signal);
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        const committed = await harness.authoring.commit(
          assessed.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
        // The record id hashes the whole record, so equal records have equal ids.
        expect(committed.accepted).toEqual(projected(requests.at(-1)!));
        expect(committed.accepted).toEqual(file.history.accepted());
        const delivered = committed.accepted;
        if (delivered.deliveryIntentId !== undefined) {
          expect(
            await harness.history.completeDelivery({
              acceptedRevisionId: delivered.acceptedRevisionId,
              acceptedRecordId: delivered.acceptedRecordId,
              deliveryIntentId: delivered.deliveryIntentId,
            }),
          ).toBe(true);
        }
        expect((await recoverT5cAccepted(harness)).outcome.kind).toBe("recovered");
        return committed.accepted;
      };
      const opening = await commitAndCompare({
        kind: "project-opening",
        source: t3jProjectSource(),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: harness.openingContext,
      });
      expect(opening.styleRoot).toBeDefined();
      expect(opening.deliveryIntentId).toBeDefined();
      // A source-only successor, then one that changes the style.
      await commitAndCompare(await t5cSuccessorRequest(history, 18));
      const styled = await commitAndCompare(await t5cSuccessorRequest(history, 19, "mx-4 p-4"));
      expect(styled.authoredSites.correspondenceId).toBeDefined();
      expect(requests).toHaveLength(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("file-route admission", () => {
  test("the production policy admits a compiled HTTP entry, a helper-only route directory and API-only file pages", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-file-route-refusal-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "file-route-refusal-session",
        walEpoch: "file-route-refusal-epoch",
        mode: "serving",
      });
      const retained = await t5cHarness(file.history, { productionOwners: true });
      const policy = createProjectAdmissionPolicyV1({ confirmations: false });
      let policyFacts: PreparedProjectAdmissionPolicyFactsV1 | undefined;
      const capturing: typeof policy = Object.freeze({
        ...policy,
        evaluate(input: Parameters<typeof policy.evaluate>[0]) {
          policyFacts = input.readPolicyFacts?.();
          return policy.evaluate(input);
        },
      });
      const authoring = bindT5cCoordinator({
        history: retained.history as never,
        preparation: retained.preparation,
        policy: capturing,
      });
      const { id: _id, ...base } = context();
      const routed = retained.installedChecker.select(
        resolvedDerivationContextV1({
          ...base,
          admissionConfiguration: Object.freeze({
            ...base.admissionConfiguration,
            routing: Object.freeze({ directory: "app/routes", pages: "explicit" as const }),
          }),
        }),
      ).context;
      const opening = (route: string) => {
        const source = t3jProjectSource();
        return Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files,
              Object.freeze({
                path: "app/routes/api/ping.ts",
                kind: "module" as const,
                bytes: E.encode(route),
              }),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: routed,
        });
      };
      const admitted = await authoring.assess(
        opening(
          'let hits = 0;\nexport function GET(): string { return "pong"; }\n' +
            "export function POST(): number { hits = hits + 1; return hits; }\n",
        ),
        new AbortController().signal,
      );
      expect(admitted).toMatchObject({ kind: "ready" });
      // The handlers are server entry roots: policy facts carry the writing handler's effects.
      const post = policyFacts?.current.callables.find(
        (row) =>
          row.ref.scope === "module" &&
          row.ref.modulePath === "app/routes/api/ping.ts" &&
          row.ref.localName === "POST",
      );
      expect(post?.effects).toContainEqual({
        kind: "writes",
        subject: "module:hits",
        tier: "exact",
      });
      if (admitted.kind !== "ready") throw new Error(`HTTP entry ${admitted.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, admitted.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // The same directory holding only a helper has no route roles and is admitted.
      const helperOnly = await authoring.assess(
        opening("export const limit = 1;\n"),
        new AbortController().signal,
      );
      expect(helperOnly).toMatchObject({ kind: "ready" });
      if (helperOnly.kind !== "ready") throw new Error(`helper ${helperOnly.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, helperOnly.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // With file pages, a directory holding only HTTP handlers has no page tree and needs no Router root.
      const filePages = retained.installedChecker.select(
        resolvedDerivationContextV1({
          ...base,
          admissionConfiguration: Object.freeze({
            ...base.admissionConfiguration,
            routing: Object.freeze({ directory: "app/routes", pages: "files" as const }),
          }),
        }),
      ).context;
      const apiOnly = await authoring.assess(
        Object.freeze({
          ...opening('export function GET(): string { return "pong"; }\n'),
          derivationContext: filePages,
        }),
        new AbortController().signal,
      );
      if (apiOnly.kind !== "ready") throw new Error(JSON.stringify(apiOnly).slice(0, 2000));
      // It publishes: the client entry renders under a generated root, beside the method table.
      await expect(
        authoring.commit(apiOnly.candidate, undefined, new AbortController().signal, "agent"),
      ).resolves.toMatchObject({ kind: "accepted" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("file pages: an opening and warm filter, body and sibling-page successors commit with counted work", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-file-page-successors-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "file-page-successor-session",
        walEpoch: "file-page-successor-epoch",
        mode: "serving",
      });
      // Production owners under a Helm root, as the project service runs them.
      const retained = await t5cHarness(file.history, { productionOwners: true, helmRoot: true });
      const authoring = bindT5cCoordinator({
        history: retained.history as never,
        preparation: retained.preparation,
        policy: createProjectAdmissionPolicyV1({ confirmations: false }),
      });
      const { id: _id, ...base } = context();
      const routedBase = resolvedDerivationContextV1({
        ...base,
        admissionConfiguration: Object.freeze({
          ...base.admissionConfiguration,
          routing: Object.freeze({ directory: "app/routes", pages: "files" as const }),
        }),
      });
      const routed = retained.installedChecker.select(routedBase).context;
      const person = (label: string, ids: string) =>
        'import { useParams } from "@solidjs/router";\n' +
        'import { person } from "../../people-data";\n' +
        `export const route = { preload: ({ params }: { params: { id: string } }) => person(params.id), matchFilters: { id: ${ids} } };\n` +
        `export default function Person() { const params = useParams(); return <p>${label} {params.id} {person(params.id ?? "")}</p>; }\n`;
      const sources = (pages: Readonly<Record<string, string>>) =>
        Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            Object.entries({
              "app/main.tsx":
                'import "./styles.css";\nimport { Router } from "./router";\nexport function App() { return <main class="p-4"><Router /></main>; }\n',
              "app/router.ts":
                'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
                'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
              "app/people-data.ts":
                'import { action, query } from "@solidjs/router";\n' +
                'export const person = query(async (id: string): Promise<string> => { "use server"; return "loaded " + id; }, "person");\n' +
                'export const rename = action(async (id: string): Promise<string> => { "use server"; return id; });\n',
              "app/routes/index.tsx": "export default function Home() { return <h1>Home</h1>; }\n",
              "app/routes/people.tsx":
                "export default function People(props: { children?: unknown }) { return <section><h2>People</h2>{props.children}</section>; }\n",
              ...pages,
            })
              .map(([path, text]) =>
                Object.freeze({
                  path,
                  kind: "module" as "module" | "stylesheet",
                  bytes: E.encode(text),
                }),
              )
              .concat([
                Object.freeze({
                  path: "app/styles.css",
                  kind: "stylesheet" as const,
                  bytes: E.encode(".p-4 { padding: 1rem; }\n"),
                }),
              ])
              .sort((left, right) => (left.path < right.path ? -1 : 1)),
          ),
        });
      const commit = async (request: Parameters<typeof authoring.assess>[0]) => {
        const counts: Record<string, number> = {};
        const sink = globalThis as { __karstWorkSinkV1?: unknown };
        sink.__karstWorkSinkV1 = {
          count: (name: string, amount: number) => {
            counts[name] = (counts[name] ?? 0) + amount;
          },
          span() {},
          mark() {},
        };
        try {
          const assessed = await authoring.assess(request, new AbortController().signal);
          if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed).slice(0, 2000));
          const accepted = await authoring.commit(
            assessed.candidate,
            undefined,
            new AbortController().signal,
            "agent",
          );
          if (accepted.kind !== "accepted")
            throw new Error(JSON.stringify(accepted).slice(0, 2000));
          return { assessed, counts };
        } finally {
          delete sink.__karstWorkSinkV1;
        }
      };
      // File-route derivation and client compile jobs issued.
      const fileRouteCounts = (counts: Record<string, number>) =>
        Object.fromEntries(
          Object.entries(counts).filter(
            ([name]) =>
              name.startsWith("file-routes.") ||
              name.startsWith("gate.complete-owners") ||
              name === "client-executor.compile-jobs.issued",
          ),
        );
      // The gate's type check: the source files it projected and the documents it created.
      const typecheck = (step: { assessed: { work: { preparation: readonly unknown[] } } }) => {
        const installedChecker = (
          step.assessed.work.preparation[0] as {
            installedChecker: {
              projection: { sourcePathsRead: number };
              checks: readonly { documentsCreated: number }[];
            };
          }
        ).installedChecker;
        return {
          sourcePathsRead: installedChecker.projection.sourcePathsRead,
          documentsCreated: installedChecker.checks[0]!.documentsCreated,
        };
      };
      await commit(
        Object.freeze({
          kind: "project-opening" as const,
          source: sources({ "app/routes/people/[id].tsx": person("Person", '["1", "2"]') }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: routed,
        }),
      );
      // A `route` config edit (the filter) re-derives that page's facts and the structure's config flag only.
      const filter = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources({ "app/routes/people/[id].tsx": person("Person", '["1", "2", "3"]') }) as never,
          routedBase,
        ),
      );
      expect(filter.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      // The opening keyed the Router carrier, so this edit retains it and compiles only the page's
      // two declarations (its module scope and `Person`).
      expect(fileRouteCounts(filter.counts)).toMatchObject({
        "file-routes.module-facts": 1,
        "client-executor.compile-jobs.issued": 2,
      });
      expect(fileRouteCounts(filter.counts)).not.toHaveProperty("file-routes.inventory-builds");
      // A page body edit: no inventory, structure or route-table work, one compile job, and a type
      // check of that page alone.
      const body = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources({ "app/routes/people/[id].tsx": person("Member", '["1", "2", "3"]') }) as never,
          routedBase,
        ),
      );
      expect(body.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      expect(fileRouteCounts(body.counts)).toEqual({
        "file-routes.module-facts": 1,
        "client-executor.compile-jobs.issued": 1,
      });
      expect(typecheck(body)).toEqual({ sourcePathsRead: 1, documentsCreated: 0 });
      // A sibling page: one module's facts, one inventory, structure and manifest.
      const sibling = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources({
            "app/routes/people/[id].tsx": person("Member", '["1", "2", "3"]'),
            "app/routes/about.tsx": "export default function About() { return <h1>About</h1>; }\n",
          }) as never,
          routedBase,
        ),
      );
      expect(sibling.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      // The manifest is inline in the Router initializer: the client compiles the new page and the
      // Router module. The carrier's entry emission reuses what the opening compiled for App and
      // the Helm root under its complete slot set: their outputs asked the same of both sets.
      expect(fileRouteCounts(sibling.counts)).toEqual({
        "file-routes.module-facts": 1,
        "file-routes.inventory-builds": 1,
        "file-routes.page-structure-builds": 1,
        "client-executor.compile-jobs.issued": 2,
      });
      expect(typecheck(sibling)).toEqual({ sourcePathsRead: 1, documentsCreated: 1 });
      // An HTTP route file added to the accepted file-pages project
      // commits warm and gets the method table.
      const steady = { "app/routes/people/[id].tsx": person("Member", '["1", "2", "3"]') };
      const ping = {
        "app/routes/api/ping.ts": 'export function GET(): string { return "pong"; }\n',
      };
      const added = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources({
            ...steady,
            "app/routes/about.tsx": "export default function About() { return <h1>About</h1>; }\n",
            ...ping,
          }) as never,
          routedBase,
        ),
      );
      expect(added.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      const ownersOf = (step: { assessed: { candidate: { prepared: PreparedRevisionV3 } } }) => {
        const handoff = retained.preparation.preparedHandoff(step.assessed.candidate.prepared);
        if (handoff === undefined) throw new Error("prepared owners required");
        return handoff.facts.ownerOutputs;
      };
      const methods = (step: Parameters<typeof ownersOf>[0]) =>
        ownersOf(step).server.artifact.httpEntries?.entries.map((row) => [
          row.method,
          row.path,
          row.file,
          row.page ?? false,
        ]);
      expect(methods(added)).toEqual([["GET", "/api/ping", "app/routes/api/ping.ts", false]]);
      // The about page becomes a mixed file whose GET reads a module only it imports.
      const mixed = (body: string) => ({
        ...steady,
        ...ping,
        "app/lib/secret.ts": 'export function secret(): string { return "SERVER-ONLY-SECRET"; }\n',
        "app/routes/about.tsx":
          'import { secret } from "../lib/secret";\n' +
          `export function GET(): string { return secret() + "${body}"; }\n` +
          "export default function About() { return <h1>About</h1>; }\n",
      });
      const toMixed = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources(mixed("GET-BODY-1")) as never,
          routedBase,
        ),
      );
      expect(toMixed.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      expect(methods(toMixed)).toEqual([
        ["GET", "/about", "app/routes/about.tsx", true],
        ["GET", "/api/ping", "app/routes/api/ping.ts", false],
      ]);
      const browser = async (step: Parameters<typeof ownersOf>[0]) => {
        const publication = await materializeClientRevisionPublicationOwnerV1(
          ownersOf(step).client,
        );
        return [
          publication.cold,
          ...(publication.uiBrowserModules ?? []),
          ...publication.dynamicModules,
        ]
          .flatMap((module) =>
            module === undefined ? [] : [new TextDecoder().decode(module.bytes)],
          )
          .join("\n");
      };
      expect(await browser(toMixed)).toContain("<h1>About");
      expect(await browser(toMixed)).not.toMatch(/GET-BODY-1|SERVER-ONLY-SECRET|pong/u);
      expect(ownersOf(toMixed).server.artifact.serverModules!["app/routes/about.js"]).toContain(
        "GET-BODY-1",
      );
      // A handler body edit projects the mixed file again, and only it.
      const handlerEdit = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources(mixed("GET-BODY-2")) as never,
          routedBase,
        ),
      );
      expect(handlerEdit.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      expect(fileRouteCounts(handlerEdit.counts)).toMatchObject({
        "file-routes.module-facts": 1,
        "file-routes.mixed-projections": 1,
      });
      expect(fileRouteCounts(handlerEdit.counts)).not.toHaveProperty(
        "file-routes.inventory-builds",
      );
      // Each successor with HTTP entries binds its method table once and derives the client projection.
      for (const step of [added, toMixed, handlerEdit]) {
        expect(fileRouteCounts(step.counts)["file-routes.http-table-binds"]).toBe(1);
        expect(fileRouteCounts(step.counts)["file-routes.client-projections"]).toBeGreaterThan(0);
      }
      // Another page's body edit projects no module.
      const otherEdit = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources({
            ...mixed("GET-BODY-2"),
            "app/routes/people/[id].tsx": person("Friend", '["1", "2", "3"]'),
          }) as never,
          routedBase,
        ),
      );
      expect(otherEdit.assessed.work.preparation).toMatchObject([{ mode: "warm" }]);
      expect(fileRouteCounts(otherEdit.counts)).toMatchObject({ "file-routes.module-facts": 1 });
      expect(fileRouteCounts(otherEdit.counts)).not.toHaveProperty("file-routes.mixed-projections");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);

  test("a createRouter table: warm edits of a component module it names and of its rows commit", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-router-table-successors-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "router-table-successor-session",
        walEpoch: "router-table-successor-epoch",
        mode: "serving",
      });
      // Production owners under a Helm root, as the project service runs them.
      const retained = await t5cHarness(file.history, { productionOwners: true, helmRoot: true });
      const authoring = bindT5cCoordinator({
        history: retained.history as never,
        preparation: retained.preparation,
        policy: createProjectAdmissionPolicyV1({ confirmations: false }),
      });
      const sources = (about: string, rows = "") =>
        Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            Object.entries({
              "app/main.tsx":
                'import "./styles.css";\nimport { Router } from "./router";\n' +
                "export function App() { return <Router>{(props) => <main>{props.children}</main>}</Router>; }\n",
              "app/router.tsx":
                'import { createRouter, defineRoute } from "@solidjs/router";\nimport { About } from "./about";\nimport { Home } from "./home";\n' +
                `export const Router = createRouter({ routes: [defineRoute({ path: "/", component: Home }), { path: "/about", component: About }${rows}] });\n`,
              "app/home.tsx": "export function Home() { return <h1>Home</h1>; }\n",
              // `Count` is no route component: only the complete query census holds its query.
              "app/about.tsx": `import { Count } from "./count";\nexport function About() { return <h1>${about}<Count /></h1>; }\n`,
              "app/count.tsx":
                'import { query } from "@solidjs/router";\n' +
                'const count = query(async (): Promise<number> => { "use server"; return 1; }, "count");\n' +
                "export function Count() { return <em>{count()}</em>; }\n",
            })
              .map(([path, text]) =>
                Object.freeze({
                  path,
                  kind: "module" as "module" | "stylesheet",
                  bytes: E.encode(text),
                }),
              )
              .concat([
                Object.freeze({
                  path: "app/styles.css",
                  kind: "stylesheet" as const,
                  bytes: E.encode("main { padding: 1rem; }\n"),
                }),
              ])
              .sort((left, right) => (left.path < right.path ? -1 : 1)),
          ),
        });
      const commit = async (request: Parameters<typeof authoring.assess>[0]) => {
        const assessed = await authoring.assess(request, new AbortController().signal);
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed).slice(0, 2000));
        const accepted = await authoring.commit(
          assessed.candidate,
          undefined,
          new AbortController().signal,
          "agent",
        );
        if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted).slice(0, 2000));
        return assessed;
      };
      // A step's single-flight publication: its client revision carries it, its browser modules
      // export none.
      const CARRIED = { carried: true, exported: 0 };
      const publications = async (assessed: Awaited<ReturnType<typeof commit>>) => {
        const handoff = retained.preparation.preparedHandoff(assessed.candidate.prepared);
        if (handoff === undefined) throw new Error("prepared owners required");
        const publication = await materializeClientRevisionPublicationOwnerV1(
          handoff.facts.ownerOutputs.client,
        );
        return {
          carried: publication.singleFlightPublication !== undefined,
          exported: [publication.cold, ...publication.dynamicModules].filter((module) =>
            new TextDecoder()
              .decode(module?.bytes)
              .includes(`export const ${NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT} =`),
          ).length,
        };
      };
      const opening = await commit(
        Object.freeze({
          kind: "project-opening" as const,
          source: sources("About"),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: retained.openingContext,
        }),
      );
      expect(await publications(opening)).toEqual(CARRIED);
      // The table's owner checks its rows against the component modules they name, so a warm
      // edit of one compiles the table with that module in view, and with the complete query
      // census and the single-flight publication its Router slot carries.
      const body = await commit(
        await t5cSourceReplacementRequest(file.history, sources("About edited") as never),
      );
      expect(body.work.preparation).toMatchObject([{ mode: "warm" }]);
      expect(await publications(body)).toEqual(CARRIED);
      const row = await commit(
        await t5cSourceReplacementRequest(
          file.history,
          sources("About edited", ', { path: "/again", component: Home }') as never,
        ),
      );
      expect(row.work.preparation).toMatchObject([{ mode: "warm" }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);

  test("HTTP route files admit beside file pages; a GET at another file's page path refuses in both page modes", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-file-route-roles-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "file-route-roles-session",
        walEpoch: "file-route-roles-epoch",
        mode: "serving",
      });
      const retained = await t5cHarness(file.history, { productionOwners: true });
      const authoring = bindT5cCoordinator({
        history: retained.history as never,
        preparation: retained.preparation,
        policy: createProjectAdmissionPolicyV1({ confirmations: false }),
      });
      const { id: _id, ...base } = context();
      const routedAs = (pages: "files" | "explicit") =>
        retained.installedChecker.select(
          resolvedDerivationContextV1({
            ...base,
            admissionConfiguration: Object.freeze({
              ...base.admissionConfiguration,
              routing: Object.freeze({ directory: "app/routes", pages }),
            }),
          }),
        ).context;
      const source = t3jProjectSource();
      // An added file replaces the fixture's file at its path (`app/main.tsx`, the entry).
      const opening = (pages: "files" | "explicit", added: Readonly<Record<string, string>>) =>
        Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files.filter((row) => !Object.hasOwn(added, row.path)),
              ...Object.entries(added).map(([path, text]) =>
                Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
              ),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: routedAs(pages),
        });
      const ping = {
        "app/routes/api/ping.ts": 'export function GET(): string { return "pong"; }\n',
      };
      // File pages serve an HTTP-only route file exactly as explicit pages do.
      const router = {
        "app/router.ts":
          'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
          'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
        "app/main.tsx":
          'import "./styles.css";\nimport { Router } from "./router";\n' +
          "export function App() { return <Router>{(props) => props.children}</Router>; }\n",
        "app/routes/about.tsx": "export default function About() { return <main>about</main>; }\n",
      };
      const admitted = await authoring.assess(
        opening("files", { ...router, ...ping }),
        new AbortController().signal,
      );
      expect(admitted).toMatchObject({ kind: "ready" });
      if (admitted.kind !== "ready") throw new Error(`file-pages HTTP entry ${admitted.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, admitted.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // A GET in another file at a file page's path would answer every visit to the page.
      expect(
        await authoring.assess(
          opening("files", {
            ...router,
            "app/routes/(api)/about.ts": ping["app/routes/api/ping.ts"],
          }),
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        stage: "preparation",
        diagnostics: [
          {
            code: "KST_ROUTE_PATH_CONFLICT",
            fault: "user",
            repair: {
              id: "route-pattern-conflict",
              params: {
                kind: "http-page",
                pattern: "/about",
                files: ["app/routes/(api)/about.ts", "app/routes/about.tsx"],
                methods: ["GET"],
              },
            },
          },
        ],
      });
      // A relaxed-interpreted mixed file: the interpreted client unit cannot omit its handlers.
      expect(
        await authoring.assess(
          opening("files", {
            ...router,
            "app/routes/about.tsx":
              '"use interpreter";\n' +
              'export function GET(): string { return "about"; }\nexport default function About() { return <main>about</main>; }\n',
          }),
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
            fault: "user",
            repair: {
              id: "http-profile-unsupported",
              params: {
                file: "app/routes/about.tsx",
                reason: "interpreted-page",
                methods: ["GET"],
                routeFiles: ["app/routes/about.tsx"],
              },
            },
          },
        ],
      });
      // Explicit pages: the GET/HEAD-versus-page check reads the declared rows of the shared route
      // projection, so a nested Router-table page at the handler's path refuses (KST_ROUTE_PATH_CONFLICT http-page),
      // before any owner compiles.
      const explicitHttpPage = {
        kind: "refused",
        stage: "preparation",
        diagnostics: [
          {
            code: "KST_ROUTE_PATH_CONFLICT",
            fault: "user",
            repair: {
              id: "route-pattern-conflict",
              params: {
                kind: "http-page",
                pattern: "/api/ping",
                files: ["app/pages.tsx", "app/routes/api/ping.ts"],
                methods: ["GET"],
              },
            },
          },
        ],
      };
      const entry = {
        "app/main.tsx":
          'import { Router } from "./pages";\nexport default function App() { return <Router />; }\n',
      };
      const declared = (path: string) => ({
        ...entry,
        "app/pages.tsx":
          'import { createRouter } from "@solidjs/router";\n' +
          "function Ping() { return <main>ping</main>; }\n" +
          `export const Router = createRouter({ routes: [{ path: "/api", children: [{ path: "${path}", component: Ping }] }] });\n`,
      });
      expect(
        await authoring.assess(
          opening("explicit", { ...declared("/ping"), ...ping }),
          new AbortController().signal,
        ),
      ).toMatchObject(explicitHttpPage);
      // The declared rows include `children` a Router table imports from another module.
      const imported = {
        ...entry,
        "app/children.tsx":
          "function Ping() { return <main>ping</main>; }\n" +
          'export const children = [{ path: "/ping", component: Ping }];\n',
        "app/pages.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { children } from "./children";\n' +
          'export const Router = createRouter({ routes: [{ path: "/api", children }] });\n',
      };
      expect(
        await authoring.assess(
          opening("explicit", { ...imported, ...ping }),
          new AbortController().signal,
        ),
      ).toMatchObject(explicitHttpPage);
      expect(retained.history.accepted()).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("file pages with a router root admit; without one, and generated imports outside file pages, refuse coded", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-file-page-refusal-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "file-page-refusal-session",
        walEpoch: "file-page-refusal-epoch",
        mode: "serving",
      });
      const retained = await t5cHarness(file.history, { productionOwners: true });
      const authoring = bindT5cCoordinator({
        history: retained.history as never,
        preparation: retained.preparation,
        policy: createProjectAdmissionPolicyV1({ confirmations: false }),
      });
      const { id: _id, ...base } = context();
      const routed = retained.installedChecker.select(
        resolvedDerivationContextV1({
          ...base,
          admissionConfiguration: Object.freeze({
            ...base.admissionConfiguration,
            routing: Object.freeze({ directory: "app/routes", pages: "files" as const }),
          }),
        }),
      ).context;
      const source = t3jProjectSource();
      const about = {
        "app/routes/about.tsx": "export default function About() { return <main>about</main>; }\n",
      };
      const router = {
        "app/router.ts":
          'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
          'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
      };
      // Lazily routed pages: a default and a named export, and a module with no default export.
      const pages = {
        "app/pages/about.tsx":
          "export default function About() { return <main>about</main>; }\n" +
          "export function Team() { return <main>team</main>; }\n",
        "app/pages/team.tsx": "export function Team() { return <main>team</main>; }\n",
      };
      const declared = {
        "app/declared.tsx":
          'import { defineRoutes } from "@solidjs/router";\n' +
          'function Home() { return <main>home</main>; }\nexport const routes = defineRoutes([{ path: "/", component: Home }]);\n',
      };
      // An added file replaces the fixture's file at its path (`app/main.tsx`, the entry).
      const opening = (
        added: Readonly<Record<string, string>>,
        derivationContext: typeof routed = routed,
      ) =>
        Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files.filter((row) => !Object.hasOwn(added, row.path)),
              ...Object.entries(added).map(([path, text]) =>
                Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
              ),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext,
        });
      const refusal = async (
        added: Readonly<Record<string, string>>,
        params: Readonly<Record<string, unknown>>,
        derivationContext?: typeof routed,
      ) => {
        expect(
          await authoring.assess(opening(added, derivationContext), new AbortController().signal),
          JSON.stringify(params),
        ).toMatchObject({
          kind: "refused",
          stage: "preparation",
          diagnostics: [{ code: "KST_ROUTER_ROOT_CONFLICT", fault: "user", repair: { params } }],
        });
        expect(retained.history.accepted()).toBeNull();
      };
      // The entry renders the Router; a root nothing renders serves no page and refuses.
      const entry = (name: string, from: string) => ({
        "app/main.tsx":
          `import "./styles.css";\nimport { ${name} } from "./${from}";\n` +
          `export function App() { return <${name}>{(props) => props.children}</${name}>; }\n`,
      });
      await refusal(
        { ...router, ...about },
        { reason: "router-unrendered", files: ["app/router.ts"] },
      );
      // With its rendered router root the eager manifest serves the page: the production owners
      // admit it.
      const admitted = await authoring.assess(
        opening({ ...router, ...about, ...entry("Router", "router") }),
        new AbortController().signal,
      );
      expect(admitted).toMatchObject({ kind: "ready" });
      if (admitted.kind !== "ready") throw new Error(`file pages ${admitted.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, admitted.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // A root layout is the Router's render-prop child (`RouterProps.children`): it runs inside
      // Router context, so a layout reading `useLocation`, as a filled AppShellNav does, type-checks.
      const shell = {
        "app/shell.tsx":
          'import type { JSX } from "@solidjs/web";\nimport { useLocation } from "@solidjs/router";\n' +
          "export function Shell(props: { readonly children?: JSX.Element }) {\n" +
          "  const location = useLocation();\n  return <div><nav>{location.pathname}</nav>{props.children}</div>;\n}\n",
        "app/main.tsx":
          'import "./styles.css";\nimport { Router } from "./router";\nimport { Shell } from "./shell";\n' +
          "export function App() { return <Router>{(props) => <Shell>{props.children}</Shell>}</Router>; }\n",
      };
      const layered = await authoring.assess(
        opening({ ...router, ...about, ...shell }),
        new AbortController().signal,
      );
      expect(layered).toMatchObject({ kind: "ready" });
      if (layered.kind !== "ready") throw new Error(`render-prop layout ${layered.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, layered.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // Without one, the null owner refuses with the inventory's root code, never a generated root.
      for (const [added, code] of [
        [about, "KST_ROUTER_ROOT_MISSING"],
        [{ ...declared, ...about }, "KST_ROUTER_ROOT_CONFLICT"],
      ] as const) {
        const refused = await authoring.assess(opening(added), new AbortController().signal);
        expect(refused, code).toMatchObject({ kind: "refused", stage: "preparation" });
        expect(
          (refused as { diagnostics: readonly { code: string; fault: string }[] }).diagnostics[0],
          code,
        ).toMatchObject({ code, fault: "user" });
        expect(retained.history.accepted()).toBeNull();
      }
      // A `createRouter` table beside file pages competes with their root (KST_ROUTER_ROOT_CONFLICT `router-table`).
      const table = {
        "app/table.tsx":
          'import { createRouter, defineRoute } from "@solidjs/router";\n' +
          "function Home() { return <main>home</main>; }\n" +
          'export const Table = createRouter({ routes: [defineRoute({ path: "/", component: Home })] });\n',
      };
      await refusal(
        { ...router, ...about, ...table, ...entry("Router", "router") },
        {
          reason: "router-table",
          files: ["app/router.ts", "app/table.tsx"],
          directory: "app/routes",
        },
      );
      // An exported `routes = defineRoutes([...])` beside file pages competes with their root too
      // (KST_ROUTER_ROOT_CONFLICT `declared-routes`).
      await refusal(
        { ...router, ...about, ...declared, ...entry("Router", "router") },
        {
          reason: "declared-routes",
          files: ["app/declared.tsx", "app/router.ts"],
          directory: "app/routes",
        },
      );
      // Outside file pages the same export is an ordinary value: no module renders a Router, so
      // the generated root serves the entry on every path.
      const stray = await authoring.assess(
        opening(declared, retained.openingContext),
        new AbortController().signal,
      );
      expect(stray).toMatchObject({ kind: "ready" });
      if (stray.kind !== "ready") throw new Error(`stray defineRoutes export ${stray.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, stray.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // Outside file pages the table is the Router the entry renders.
      const tableRendered = await authoring.assess(
        opening({ ...table, ...entry("Table", "table") }, retained.openingContext),
        new AbortController().signal,
      );
      expect(tableRendered).toMatchObject({ kind: "ready" });
      if (tableRendered.kind !== "ready")
        throw new Error(`createRouter table ${tableRendered.kind}`);
      await expect(
        abandonProjectAuthoringAttemptV1(authoring, tableRendered.candidate),
      ).resolves.toMatchObject({ kind: "released" });
      // A table over `defineRoutes` consts of its own module, one const or several composed as
      // children, is still the Router the entry renders; the client entry stays the entry's App.
      for (const routes of [
        'const routes = defineRoutes([{ path: "/", component: Home }]);\n' +
          "export const Table = createRouter({ routes });\n",
        'const a = defineRoutes([{ path: "/", component: Home }]);\n' +
          'const b = defineRoutes([{ path: "/b", component: Home }]);\n' +
          'export const Table = createRouter({ routes: [{ path: "/a", children: a }, { path: "/c", children: b }] });\n',
        // An inline JSX route component beside server code: the server copy omits the table, so
        // effects analysis never reads its JSX.
        'export async function ping(): Promise<number> { "use server"; return 1; }\n' +
          'export const Table = createRouter({ routes: [{ path: "/", component: () => <p>inline</p> }] });\n',
        // The same in a `defineRoutes` const the table names, beside a named component.
        'export async function ping(): Promise<number> { "use server"; return 1; }\n' +
          'const routes = defineRoutes([{ path: "/h", component: Home }, { path: "/", component: () => <p>inline</p> }]);\n' +
          "export const Table = createRouter({ routes });\n",
      ]) {
        const composed = await authoring.assess(
          opening(
            {
              "app/table.tsx":
                'import { createRouter, defineRoutes } from "@solidjs/router";\n' +
                "function Home() { return <main>home</main>; }\n" +
                routes,
              ...entry("Table", "table"),
            },
            retained.openingContext,
          ),
          new AbortController().signal,
        );
        expect(composed, routes).toMatchObject({ kind: "ready" });
        if (composed.kind !== "ready") throw new Error(`composed table ${composed.kind}`);
        await expect(
          abandonProjectAuthoringAttemptV1(authoring, composed.candidate),
        ).resolves.toMatchObject({ kind: "released" });
      }
      // Lazy rows beside server code: Karst loads the page with the app, so the server copy omits
      // the table and its `import()`, as for a static row (no KST_UNSUPPORTED_SOURCE_FORM). A `const About =
      // lazy(...)` the row names is omitted with it. The Router tree takes the page's slot.
      for (const [about, component] of [
        ["", 'lazy(() => import("./pages/about"))'],
        ["", 'lazy(() => import("./pages/about"), { export: "Team" })'],
        ['const About = lazy(() => import("./pages/about"));\n', "About"],
      ]) {
        const lazyRows = await authoring.assess(
          opening(
            {
              "app/table.tsx":
                'import { createRouter } from "@solidjs/router";\nimport { lazy } from "solid-js";\n' +
                "function Home() { return <main>home</main>; }\n" +
                'export async function ping(): Promise<number> { "use server"; return 1; }\n' +
                about +
                `export const Table = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: ${component} }] });\n`,
              ...pages,
              ...entry("Table", "table"),
            },
            retained.openingContext,
          ),
          new AbortController().signal,
        );
        expect(lazyRows, component).toMatchObject({ kind: "ready" });
        if (lazyRows.kind !== "ready") throw new Error(`lazy rows ${lazyRows.kind}`);
        await expect(
          abandonProjectAuthoringAttemptV1(authoring, lazyRows.candidate),
        ).resolves.toMatchObject({ kind: "released" });
      }
      // Router materializes `routes` and `children` as lists: one route object in either place is
      // an unread row, as is a `routes` value or entry built at run time and a `lazy(...)` row
      // Karst does not read or whose module lacks the export, or that sits in a table the server
      // copy keeps (a `defineRoute(...)` row, a `paths` export) beside server code, where its
      // `import()` would refuse KST_UNSUPPORTED_SOURCE_FORM. Each refuses KST_ROUTER_ROOT_CONFLICT `unread-rows`, never admitted.
      for (const routes of [
        'export const Table = createRouter({ routes: { path: "/", component: Home } });\n',
        'export const Table = createRouter({ routes: [{ path: "/", component: Home, children: { path: "x", component: Home } }] });\n',
        'function make() { return [{ path: "/", component: Home }]; }\nexport const Table = createRouter({ routes: make() });\n',
        'const base = [{ path: "/b", component: Home }];\nexport const Table = createRouter({ routes: [...base, { path: "/", component: Home }] });\n',
        'export const Table = createRouter({ routes: [{ path: "/about", component: lazy(() => import("./pages/about").then((m) => ({ default: m.Team }))) }] });\n',
        'export const Table = createRouter({ routes: [{ path: "/team", component: lazy(() => import("./pages/team")) }] });\n',
        'import { defineRoute } from "@solidjs/router";\n' +
          'export async function ping(): Promise<number> { "use server"; return 1; }\n' +
          'export const Table = createRouter({ routes: [defineRoute({ path: "/about", component: lazy(() => import("./pages/about")) })] });\n',
        'export async function ping(): Promise<number> { "use server"; return 1; }\n' +
          'export const Table = createRouter({ routes: [{ path: "/about", component: lazy(() => import("./pages/about")) }] });\n' +
          "export const { paths } = Table;\n",
      ]) {
        await refusal(
          {
            "app/table.tsx":
              'import { createRouter } from "@solidjs/router";\nimport { lazy } from "solid-js";\n' +
              "function Home() { return <main>home</main>; }\n" +
              routes,
            ...pages,
            ...entry("Table", "table"),
          },
          { reason: "unread-rows", files: ["app/table.tsx"] },
          retained.openingContext,
        );
      }
      // Without routing the generated manifest does not exist: a module importing it refuses.
      await refusal(
        { ...router, ...entry("Router", "router") },
        { reason: "manifest-without-file-pages", files: ["app/router.ts"] },
        retained.openingContext,
      );
      // So under explicit pages, before any owner compiles: the client compiler cannot bind it.
      await refusal(
        { ...router, ...entry("Router", "router") },
        { reason: "manifest-without-file-pages", files: ["app/router.ts"] },
        retained.installedChecker.select(
          resolvedDerivationContextV1({
            ...base,
            admissionConfiguration: Object.freeze({
              ...base.admissionConfiguration,
              routing: Object.freeze({ directory: "app/routes", pages: "explicit" as const }),
            }),
          }),
        ).context,
      );
      // Under explicit pages a page file's default export is no page (KST_ROUTE_EXPORTS_INVALID
      // `page-export-under-explicit`). It refuses before any owner compiles, so two of them with no
      // entry component never reach client-entry selection as an ambiguous entry.
      const explicitPages = await authoring.assess(
        opening(
          {
            "app/main.tsx": 'import "./styles.css";\nexport const unused = 1;\n',
            "app/routes/a.tsx": "export default function A() { return <main>a</main>; }\n",
            "app/routes/b.tsx": "export default function B() { return <main>b</main>; }\n",
          },
          retained.installedChecker.select(
            resolvedDerivationContextV1({
              ...base,
              admissionConfiguration: Object.freeze({
                ...base.admissionConfiguration,
                routing: Object.freeze({ directory: "app/routes", pages: "explicit" as const }),
              }),
            }),
          ).context,
        ),
        new AbortController().signal,
      );
      expect(explicitPages).toMatchObject({
        kind: "refused",
        stage: "preparation",
        diagnostics: [
          {
            code: "KST_ROUTE_EXPORTS_INVALID",
            fault: "user",
            repair: {
              params: {
                file: "app/routes/a.tsx",
                reason: "page-export-under-explicit",
                exports: ["default"],
              },
            },
          },
          {
            code: "KST_ROUTE_EXPORTS_INVALID",
            repair: {
              params: { file: "app/routes/b.tsx", reason: "page-export-under-explicit" },
            },
          },
        ],
      });
      expect(retained.history.accepted()).toBeNull();
      // A table nothing renders refuses; so does a `defineRoutes` const of another module composed
      // into the table, which is a second route call; and a table that is no module-level const.
      await refusal(
        table,
        { reason: "router-unrendered", files: ["app/table.tsx"] },
        retained.openingContext,
      );
      await refusal(
        {
          "app/more.tsx":
            'import { defineRoutes } from "@solidjs/router";\n' +
            'function More() { return <main>more</main>; }\nexport const more = defineRoutes([{ path: "/more", component: More }]);\n',
          "app/table.tsx":
            'import { createRouter } from "@solidjs/router";\nimport { more } from "./more";\n' +
            "export const Table = createRouter({ routes: more });\n",
          ...entry("Table", "table"),
        },
        { reason: "several-tables", files: ["app/more.tsx", "app/table.tsx"] },
        retained.openingContext,
      );
      await refusal(
        {
          "app/main.tsx":
            'import "./styles.css";\nimport { createRouter } from "@solidjs/router";\n' +
            "function Home() { return <main>home</main>; }\n" +
            "export function App() {\n" +
            '  const Table = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
            "  return <Table>{(props) => props.children}</Table>;\n}\n",
        },
        { reason: "unread-table", files: ["app/main.tsx"] },
        retained.openingContext,
      );
      // The Router is rendered, but not by the client entry: with no component in the entry
      // module the ladder selects the exported route component, which would render outside it.
      await refusal(
        {
          "app/main.tsx": 'import "./styles.css";\nexport const unused = 1;\n',
          "app/shell.tsx":
            'import { createRouter } from "@solidjs/router";\n' +
            "export function App() { return <main>app</main>; }\n" +
            'const Router = createRouter({ routes: [{ path: "/", component: App }] });\n' +
            "export default function Root() { return <Router>{(props) => props.children}</Router>; }\n",
        },
        { reason: "router-unrendered", files: ["app/shell.tsx"], entry: "app/shell.tsx#App" },
        retained.openingContext,
      );
      // Outside file pages the generated modules do not exist: an authored import of either is a
      // user refusal at admission, never a compile-time system fault. The route manifest refuses
      // as a route conflict (KST_ROUTER_ROOT_CONFLICT), the flags module as a type error (KST_TYPE_ERROR, TS2307).
      for (const [specifier, name, diagnostic] of [
        [
          "filesystem-routing/flags",
          "serverRoutes",
          {
            code: "KST_TYPE_ERROR",
            repair: { params: { tsCode: 2307, candidateFile: "app/generated.ts" } },
          },
        ],
        [
          "virtual:file-routes",
          "pageRoutes",
          {
            code: "KST_ROUTER_ROOT_CONFLICT",
            repair: {
              params: { reason: "manifest-without-file-pages", files: ["app/generated.ts"] },
            },
          },
        ],
      ] as const) {
        const generated = {
          "app/generated.ts": `import { ${name} } from "${specifier}";\nexport const value = ${name};\n`,
        };
        const refused = await authoring.assess(
          Object.freeze({ ...opening(generated), derivationContext: retained.openingContext }),
          new AbortController().signal,
        );
        expect(refused, specifier).toMatchObject({
          kind: "refused",
          diagnostics: [{ ...diagnostic, fault: "user" }],
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

/** A successor request from the accepted revision replacing each named path's text (`null`: its accepted text). */
async function replacing(
  history: NativeAcceptedProjectHistory,
  texts: Record<string, string | null>,
) {
  const request = await t5cSuccessorRequest(history, 1);
  const accepted = history.accepted()!;
  const loaded = await history.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const changes = await Promise.all(
    Object.entries(texts).map(async ([path, text]) => {
      const prior = loaded.material.source.files.find((row) => row.path === path)!;
      return Object.freeze({
        operation: "replace-source-unit" as const,
        path,
        expectedContentHash: await sourceContentHash(prior.bytes),
        source: text === null ? Uint8Array.from(prior.bytes) : E.encode(text),
      });
    }),
  );
  return Object.freeze({
    ...request,
    change: Object.freeze({
      ...request.change,
      changes: Object.freeze(changes as [SourceUnitChangeV1, ...SourceUnitChangeV1[]]),
    }),
  });
}
/** `run`'s counts of the names starting with one of `prefixes` (`gate.chain.*`). */
async function chainCounts(run: () => Promise<unknown>, prefixes = ["gate.chain."]) {
  const counts: Record<string, number> = {};
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  holder.__karstWorkSinkV1 = {
    count(name: string, amount: number) {
      if (prefixes.some((prefix) => name.startsWith(prefix)))
        counts[name] = (counts[name] ?? 0) + amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await run();
  } finally {
    delete holder.__karstWorkSinkV1;
  }
  return counts;
}

describe("a derivation basis", () => {
  test("a successor derives from a kept candidate and equals its preparation from the accepted revision: one path restored to its accepted text, and every path restored", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-session",
        walEpoch: "derivation-basis-epoch",
        mode: "serving",
      });
      const h = await t5cHarness(file.history, { productionOwners: true });
      const signal = new AbortController().signal;
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      const main = (value: number) =>
        new TextDecoder().decode(
          t3jProjectSource(value).files.find((row) => row.path === "app/main.tsx")!.bytes,
        );
      const linked = (value: number) => `export function plain(){ return ${value}; }\n`;
      // The tip: two paths replaced, kept as a call session keeps its candidate.
      const tip = await h.authoring.assess(
        await replacing(h.history, { "app/main.tsx": main(2), "app/linked.ts": linked(8) }),
        signal,
      );
      if (tip.kind !== "ready") throw new Error(JSON.stringify(tip));
      let preempted = 0;
      expect(
        keepProjectAuthoringAttemptV1(h.authoring, tip.candidate, () => (preempted += 1)),
      ).toBe(true);
      // The next candidate replaces `app/main.tsx` again and restores `app/linked.ts`'s accepted
      // text: from the tip, `app/linked.ts` reverts. The audit (KARST_REUSE_ASSERT) prepares it
      // from the accepted revision as well and compares.
      const next = await replacing(h.history, { "app/main.tsx": main(3), "app/linked.ts": null });
      let chained: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      expect(
        await chainCounts(async () => {
          chained = await h.authoring.assess({ ...next, derivationBasis: tip.candidate }, signal);
        }),
      ).toEqual({ "gate.chain.extended": 1 });
      if (chained?.kind !== "ready") throw new Error(JSON.stringify(chained));
      // The session's own preparation does not preempt its tip.
      expect(preempted).toBe(0);
      await abandonProjectAuthoringAttemptV1(h.authoring, chained.candidate);
      // Every path restored: from the tip both revert, and the record change is empty.
      const restore = await replacing(h.history, { "app/main.tsx": null, "app/linked.ts": null });
      let restored: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      expect(
        await chainCounts(async () => {
          restored = await h.authoring.assess(
            { ...restore, derivationBasis: tip.candidate },
            signal,
          );
        }),
      ).toEqual({ "gate.chain.extended": 1 });
      if (restored?.kind !== "ready") throw new Error(JSON.stringify(restored));
      expect(preempted).toBe(0);
      await abandonProjectAuthoringAttemptV1(h.authoring, restored.candidate);
      // A basis whose checker candidate was taken never commits: history is not asked, and
      // the refused commit consumes it.
      expect(await h.authoring.commit(tip.candidate, undefined, signal, "agent")).toMatchObject({
        kind: "refused",
        reason: "preparation-changed",
      });
      expect(h.history.accepted()!.acceptedRevisionId).toBe(opened.accepted.acceptedRevisionId);
      // From the accepted revision, each input has its chained candidate's identities.
      const fromAccepted = async (request: typeof next) => {
        const assessed = await h.authoring.assess(request, signal);
        if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
        return assessed.candidate;
      };
      const restoredFresh = await fromAccepted(restore);
      expect(preempted).toBe(0);
      expect(restoredFresh.prepared.preparedId).toBe(restored.candidate.prepared.preparedId);
      await abandonProjectAuthoringAttemptV1(h.authoring, restoredFresh);
      const fresh = await fromAccepted(next);
      expect(fresh.prepared.preparedId).toBe(chained.candidate.prepared.preparedId);
      expect(fresh.gate.assessment.assessmentId).toBe(
        chained.candidate.gate.assessment.assessmentId,
      );
      expect(await h.authoring.commit(fresh, undefined, signal, "agent")).toMatchObject({
        kind: "accepted",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("a successor checks the change from its tip on the tip's checker candidate: fewer paths than from the accepted revision, and an importer's new type error refuses as a complete check does; the tip's next successor checks from the accepted revision, as does a successor of a refused candidate kept as a basis (a checker refusal, of a source change or a batch, or a gate refusal after a passing check), which never commits", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-checker-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-checker-session",
        walEpoch: "derivation-basis-checker-epoch",
        mode: "serving",
      });
      const h = await t5cHarness(file.history, { productionOwners: true });
      const signal = new AbortController().signal;
      const extra = (value: number) => `export const extra = ${value};\n`;
      const source = t3jProjectSource();
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files,
              Object.freeze({
                path: "app/extra.ts",
                kind: "module" as const,
                bytes: E.encode(extra(1)),
              }),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      // `app/main.tsx` imports `plain` and returns it as a number.
      const main =
        'import { plain } from "./linked";\n' +
        new TextDecoder().decode(
          t3jProjectSource(2).files.find((row) => row.path === "app/main.tsx")!.bytes,
        ) +
        "export function shown(): number { return plain(); }\n";
      const linked = (body: string) => `export function plain()${body}\n`;
      const counted = ["gate.chain.", "installed-checker.queried-paths"];
      const step = async (
        texts: Record<string, string>,
        basis?: ProjectAuthoringBasisV1,
        keepRefused = false,
      ) => {
        const request = await replacing(h.history, texts);
        let assessed: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
        const counts = await chainCounts(async () => {
          assessed = await h.authoring.assess(
            {
              ...request,
              ...(basis === undefined ? {} : { derivationBasis: basis }),
              ...(keepRefused ? { keepRefused: true as const } : {}),
            },
            signal,
          );
        }, counted);
        return { assessed: assessed!, counts };
      };
      const tip = await step({
        "app/main.tsx": main,
        "app/linked.ts": linked(": number { return 8; }"),
        "app/extra.ts": extra(2),
      });
      if (tip.assessed.kind !== "ready") throw new Error(JSON.stringify(tip.assessed));
      expect(keepProjectAuthoringAttemptV1(h.authoring, tip.assessed.candidate, () => {})).toBe(
        true,
      );
      // From the tip only `app/linked.ts` changed: it and its importer are queried, on
      // the tip's installed documents. The audit (KARST_REUSE_ASSERT) checks every document on a
      // fresh backend and compares.
      const kept = {
        "app/main.tsx": main,
        "app/linked.ts": linked(": number { return 9; }"),
        "app/extra.ts": extra(2),
      };
      const next = await step(kept, tip.assessed.candidate);
      expect(next.counts).toEqual({
        "gate.chain.extended": 1,
        "installed-checker.queried-paths": 2,
      });
      if (next.assessed.kind !== "ready") throw new Error(JSON.stringify(next.assessed));
      // The session keeps the new candidate and releases its tip, whose checker candidate the new
      // one superseded.
      expect(keepProjectAuthoringAttemptV1(h.authoring, next.assessed.candidate, () => {})).toBe(
        true,
      );
      await abandonProjectAuthoringAttemptV1(h.authoring, tip.assessed.candidate);
      // `plain` now returns a string: its importer fails on the chain as on a complete check.
      const broken = { ...kept, "app/linked.ts": linked(': string { return "s"; }') };
      const refused = await step(broken, next.assessed.candidate);
      expect(refused.counts).toEqual({
        "gate.chain.extended": 1,
        "installed-checker.queried-paths": 2,
      });
      expect(refused.assessed).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR" }],
      });
      // The refusal abandoned the checker chain; `next`, still kept, derives a successor that
      // checks from the accepted revision (its three changed paths).
      const again = await step({ ...kept, "app/extra.ts": extra(3) }, next.assessed.candidate);
      expect(again.counts).toEqual({
        "gate.chain.extended": 1,
        "installed-checker.queried-paths": 3,
      });
      if (again.assessed.kind !== "ready") throw new Error(JSON.stringify(again.assessed));
      await abandonProjectAuthoringAttemptV1(h.authoring, again.assessed.candidate);
      await abandonProjectAuthoringAttemptV1(h.authoring, next.assessed.candidate);
      // From the accepted revision three paths changed: the same verdict, more paths queried.
      const fresh = await step(kept);
      expect(fresh.counts).toEqual({ "installed-checker.queried-paths": 3 });
      if (fresh.assessed.kind !== "ready") throw new Error(JSON.stringify(fresh.assessed));
      expect(fresh.assessed.candidate.prepared.preparedId).toBe(
        next.assessed.candidate.prepared.preparedId,
      );
      await abandonProjectAuthoringAttemptV1(h.authoring, fresh.assessed.candidate);
      const freshBroken = await step(broken);
      expect(freshBroken.assessed).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR" }],
      });
      expect(freshBroken.assessed).not.toHaveProperty("basis");
      // Kept on refusal, a candidate only the checker refused is a basis without a checker
      // candidate: it never commits, and its successor derives from it, checks from the accepted
      // revision (three changed paths) and is the candidate a preparation from it would be.
      const keptRefused = await step(broken, undefined, true);
      expect(keptRefused.counts).toEqual({
        "gate.chain.kept-refused": 1,
        "installed-checker.queried-paths": 3,
      });
      if (keptRefused.assessed.kind !== "refused" || !("diagnostics" in keptRefused.assessed))
        throw new Error(JSON.stringify(keptRefused.assessed));
      expect(keptRefused.assessed.diagnostics).toMatchObject([{ code: "KST_TYPE_ERROR" }]);
      const basis = keptRefused.assessed.basis!;
      expect(keepProjectAuthoringAttemptV1(h.authoring, basis, () => {})).toBe(true);
      expect(await h.authoring.commit(basis as never, undefined, signal, "agent")).toMatchObject({
        kind: "refused",
        reason: "preparation-changed",
      });
      // It is completed as a prepared candidate is: a handoff with policy facts and bound style,
      // and the checker's rows.
      expect(basis.handoff).toBe(h.preparation.preparedHandoff(basis.prepared));
      expect(basis.handoff).toMatchObject({ revision: basis.prepared, policy: { revision: 1 } });
      expect(basis.handoff?.style).not.toBeNull();
      expect(basis.typeErrors).toBe(keptRefused.assessed.diagnostics);
      // A save of the same input (no `keepRefused`) derives from it, refuses alike and keeps nothing.
      const save = await step(broken, basis);
      expect(save.assessed).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR" }],
      });
      expect(save.assessed).not.toHaveProperty("basis");
      expect(save.counts).not.toHaveProperty("gate.chain.kept-refused");
      const repaired = await step(kept, basis);
      expect(repaired.counts).toEqual({
        "gate.chain.extended": 1,
        "installed-checker.queried-paths": 3,
      });
      if (repaired.assessed.kind !== "ready") throw new Error(JSON.stringify(repaired.assessed));
      expect(repaired.assessed.candidate.prepared.preparedId).toBe(
        next.assessed.candidate.prepared.preparedId,
      );
      await abandonProjectAuthoringAttemptV1(h.authoring, repaired.assessed.candidate);
      expect(await abandonProjectAuthoringAttemptV1(h.authoring, basis)).toMatchObject({
        kind: "released",
      });
      expect(await abandonProjectAuthoringAttemptV1(h.authoring, basis)).toMatchObject({
        kind: "absent",
      });
      // A refusal before the checker keeps nothing.
      const unresolved = await step(
        { ...kept, "app/extra.ts": 'export { missing as extra } from "./missing";\n' },
        undefined,
        true,
      );
      expect(unresolved.assessed).toMatchObject({ kind: "refused" });
      expect(unresolved.assessed).not.toHaveProperty("basis");
      expect(unresolved.counts).not.toHaveProperty("gate.chain.kept-refused");
      // A gate refusal after a passing check is kept alike: its checker candidate is abandoned, so
      // its successor checks from the accepted revision, and it never commits.
      let gateRefuses = true;
      const gatePolicy = Object.freeze({
        ...h.policy,
        evaluate: (...args: Parameters<typeof h.policy.evaluate>) =>
          gateRefuses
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
            : h.policy.evaluate(...args),
      });
      const gated = bindT5cCoordinator({
        history: h.history as never,
        preparation: h.preparation,
        policy: gatePolicy,
      });
      const gatedStep = async (
        texts: Record<string, string>,
        basis?: ProjectAuthoringBasisV1,
        keepRefused = false,
      ) => {
        const request = await replacing(h.history, texts);
        let assessed: Awaited<ReturnType<typeof gated.assess>> | undefined;
        const counts = await chainCounts(async () => {
          assessed = await gated.assess(
            {
              ...request,
              ...(basis === undefined ? {} : { derivationBasis: basis }),
              ...(keepRefused ? { keepRefused: true as const } : {}),
            },
            signal,
          );
        }, counted);
        return { assessed: assessed!, counts };
      };
      const unkept = await gatedStep(kept);
      expect(unkept.assessed).toMatchObject({ kind: "refused", assessment: { kind: "refused" } });
      expect(unkept.assessed).not.toHaveProperty("basis");
      const gateRefused = await gatedStep(kept, undefined, true);
      expect(gateRefused.counts).toEqual({
        "gate.chain.kept-refused": 1,
        "installed-checker.queried-paths": 3,
      });
      if (gateRefused.assessed.kind !== "refused" || !("assessment" in gateRefused.assessed))
        throw new Error(JSON.stringify(gateRefused.assessed));
      const gateBasis = gateRefused.assessed.basis!;
      expect(gateBasis).not.toHaveProperty("handoff");
      expect(keepProjectAuthoringAttemptV1(gated, gateBasis, () => {})).toBe(true);
      expect(await gated.commit(gateBasis as never, undefined, signal, "agent")).toMatchObject({
        kind: "refused",
        reason: "preparation-changed",
      });
      gateRefuses = false;
      // From the kept candidate only `app/extra.ts` changed, yet the check runs from the accepted
      // revision (three paths): the passing check was not inherited.
      const afterGate = await gatedStep({ ...kept, "app/extra.ts": extra(3) }, gateBasis);
      expect(afterGate.counts).toEqual({
        "gate.chain.extended": 1,
        "installed-checker.queried-paths": 3,
      });
      if (afterGate.assessed.kind !== "ready") throw new Error(JSON.stringify(afterGate.assessed));
      expect(afterGate.assessed.candidate.prepared.preparedId).toBe(
        again.assessed.candidate.prepared.preparedId,
      );
      await abandonProjectAuthoringAttemptV1(gated, afterGate.assessed.candidate);
      expect(await abandonProjectAuthoringAttemptV1(gated, gateBasis)).toMatchObject({
        kind: "released",
      });
      expect(await abandonProjectAuthoringAttemptV1(gated, gateBasis)).toMatchObject({
        kind: "absent",
      });
      // A batch (`project-operations`, an `application_write` prefix) asks alike: the source change
      // its fill applied is kept when only the checker refuses it.
      const { basis: fillSnapshot, ...fillChange } = (await replacing(h.history, broken)).change;
      gated.configureOperations!(
        Object.freeze({
          execute: async () =>
            ({
              kind: "applied",
              change: fillChange,
              files: Object.freeze([]),
              outcome: { kind: "applied", verification: "direct", changed: [], removed: [] },
              modules: Object.freeze([]),
              covered: false,
              unqualified: true,
              libraryPaths: [],
              templates: Object.freeze([]),
            }) as never,
        }),
      );
      let viaFill: Awaited<ReturnType<typeof gated.assess>> | undefined;
      const fillCounts = await chainCounts(async () => {
        viaFill = await gated.assess(
          {
            kind: "project-operations",
            fill: { snapshot: fillSnapshot, fills: [] } as never,
            derivationContext: (await replacing(h.history, broken)).derivationContext,
            keepRefused: true,
          },
          signal,
        );
      }, counted);
      expect(fillCounts).toEqual({
        "gate.chain.kept-refused": 1,
        "installed-checker.queried-paths": 3,
      });
      expect(viaFill).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TYPE_ERROR" }] });
      const fillBasis = (viaFill as { readonly basis?: ProjectAuthoringBasisV1 }).basis!;
      expect(await abandonProjectAuthoringAttemptV1(gated, fillBasis)).toMatchObject({
        kind: "released",
      });
      // Disposed while a gate refusal waits for its checker candidate to be abandoned, the
      // lifecycle has no pending attempt to release: the refusal keeps no basis and settles its
      // revision not-committed itself.
      gateRefuses = true;
      let reached!: () => void;
      const waiting = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let resume!: () => void;
      const resumed = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const racing = bindT5cCoordinator({
        history: h.history as never,
        preparation: Object.freeze({
          ...h.preparation,
          settlement: Object.freeze({
            ...h.preparation.settlement,
            keepAsBasis: async (prepared: PreparedRevisionV3) => {
              reached();
              await resumed;
              return h.preparation.settlement.keepAsBasis(prepared);
            },
          }),
        }),
        policy: gatePolicy,
      });
      const settledBefore = h.settle.mock.calls.length;
      const assessing = racing.assess(
        { ...(await replacing(h.history, kept)), keepRefused: true },
        signal,
      );
      await waiting;
      await expect(disposeProjectAuthoringAttemptsV1(racing)).resolves.toEqual([]);
      resume();
      const raced = await assessing;
      expect(raced).toMatchObject({ kind: "refused", assessment: { kind: "refused" } });
      expect(raced).not.toHaveProperty("basis");
      expect(h.settle.mock.calls.slice(settledBefore).map(([, result]) => result.kind)).toEqual([
        "not-committed",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("a candidate only the checker refuses is kept complete: its handoff, policy facts and style equal those of its preparation with a passing check; one whose client imports an uninstalled browser library is not kept", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-complete-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-complete-session",
        walEpoch: "derivation-basis-complete-epoch",
        mode: "serving",
      });
      // While `refuse` is set, the checker refuses a candidate whose check passed, with `tsCode`.
      let refuse = false;
      let tsCode = 2322;
      // While `unserved` is set, no browser library serves `unloadable`.
      let unserved = true;
      const unloadable = "zod";
      // The policy's verdict on the next assessment; it allows by default.
      let verdict: ReturnType<FinalAuthoringPolicyAuthorityV1["evaluate"]> = Object.freeze({
        outcome: "allow" as const,
      });
      const h = await t5cHarness(file.history, {
        productionOwners: true,
        evaluatePolicy: () => verdict,
        checkerBackend: (backend) =>
          new Proxy(backend, {
            get(target, key) {
              if (key !== "prepare" || !refuse) return Reflect.get(target, key, target);
              return async (...args: Parameters<InstalledCheckerVerdictBackendV1["prepare"]>) => {
                const checked = await target.prepare(...args);
                if (checked.kind !== "checked") return checked;
                const injected = Object.freeze({
                  code: "KST_TYPE_ERROR" as const,
                  fault: "user" as const,
                  file: "app/main.tsx",
                  line: 1,
                  col: 1,
                  tsCode,
                  message: "KST_TYPE_ERROR: injected type error",
                  repair: Object.freeze({
                    id: "resolve-type-error" as const,
                    params: Object.freeze({ tsCode }),
                  }),
                });
                return Object.freeze({
                  ...checked,
                  verdict: Object.freeze({
                    ...checked.verdict,
                    ok: false,
                    diagnostics: [injected],
                  }),
                });
              };
            },
          }),
        // As the session's library link: a specifier no browser library serves refuses KST_CLIENT_COMPILE_FAILED.
        ecosystemBuilder: (builder) =>
          Object.assign(async (options: Parameters<EcosystemBundleBuilder>[0]) => {
            if (unserved && options.specifiers.includes(unloadable))
              throw new ClientCompileError(
                "<ecosystem>",
                "specifier",
                `${JSON.stringify(unloadable)} is not an installed browser library`,
              );
            return builder(options);
          }, builder),
      });
      const signal = new AbortController().signal;
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      // A successor whose classes change, so its style is prepared.
      const request = await t5cSuccessorRequest(h.history, 2);
      refuse = true;
      const refused = await h.authoring.assess({ ...request, keepRefused: true }, signal);
      refuse = false;
      if (refused.kind !== "refused" || !("diagnostics" in refused))
        throw new Error(JSON.stringify(refused));
      expect(refused.diagnostics).toMatchObject([
        { code: "KST_TYPE_ERROR", repair: { params: { tsCode: 2322 } } },
      ]);
      const basis = refused.basis!;
      const keptHandoff = basis.handoff!;
      expect(keptHandoff).toBe(h.preparation.preparedHandoff(basis.prepared));
      expect(basis.typeErrors).toBe(refused.diagnostics);
      expect(keptHandoff.style).not.toBeNull();
      // A type error no run throws on: the gate assessed it, as a candidate a preview reads.
      const preview = basis.preview!;
      expect(preview).toMatchObject({
        prepared: basis.prepared,
        gate: { kind: "allow", assessment: { preparedId: basis.prepared.preparedId } },
        occurrence: { kind: "successor" },
      });
      expect(h.preparation.preparedHandoff(preview.prepared)).toBe(keptHandoff);
      // Neither the basis nor its preview commits: no pending attempt is the preview, and the
      // basis is a derivation basis without a checker candidate.
      for (const candidate of [basis, preview])
        expect(
          await h.authoring.commit(candidate as never, undefined, signal, "agent"),
        ).toMatchObject({
          kind: "refused",
          reason: "preparation-changed",
        });
      // Preparation itself refuses to settle it committed (it has no checker candidate).
      expect(
        await h.preparation.settlement.settle(basis.prepared, {
          kind: "committed",
          preparedRevisionId: basis.prepared.preparedId,
          acceptedRevisionId: h.history.accepted()!.acceptedRevisionId,
        }),
      ).toMatchObject({
        kind: "held",
        diagnostics: [{ message: expect.stringContaining("prepared fact frontier") }],
      });
      expect(await abandonProjectAuthoringAttemptV1(h.authoring, basis)).toMatchObject({
        kind: "released",
      });
      // A type error that throws when it runs (a missing named export, TS2614): kept, no preview.
      refuse = true;
      tsCode = 2614;
      const fatal = await h.authoring.assess({ ...request, keepRefused: true }, signal);
      refuse = false;
      tsCode = 2322;
      expect(fatal).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR", repair: { params: { tsCode: 2614 } } }],
        basis: { handoff: { revision: {} } },
      });
      const fatalBasis = (fatal as { readonly basis: ProjectAuthoringBasisV1 }).basis;
      expect(fatalBasis).not.toHaveProperty("preview");
      expect(await abandonProjectAuthoringAttemptV1(h.authoring, fatalBasis)).toMatchObject({
        kind: "released",
      });
      // The gate's verdict on a type-error-only basis: a refusal leaves no preview; a question is
      // the preview's, and even its own confirmation commits nothing.
      const typed = async () => {
        refuse = true;
        const value = await h.authoring.assess({ ...request, keepRefused: true }, signal);
        refuse = false;
        expect(value).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TYPE_ERROR" }] });
        return (value as { readonly basis: ProjectAuthoringBasisV1 }).basis as typeof basis;
      };
      verdict = Object.freeze({
        outcome: "refuse" as const,
        diagnostics: Object.freeze([
          Object.freeze({
            code: "KST_AUTHORING_COORDINATION_FAILED",
            fault: "system" as const,
            repairId: "report-system-fault",
            params: Object.freeze([]),
          }),
        ] as const),
      });
      const gateRefused = await typed();
      expect(gateRefused.handoff).toBeDefined();
      expect(gateRefused).not.toHaveProperty("preview");
      expect(await abandonProjectAuthoringAttemptV1(h.authoring, gateRefused)).toMatchObject({
        kind: "released",
      });
      verdict = Object.freeze({
        outcome: "confirmation-required" as const,
        reasons: Object.freeze(["approve-typed-preview"] as const),
      });
      const asking = await typed();
      verdict = Object.freeze({ outcome: "allow" as const });
      const asked = asking.preview!;
      expect(asked.gate).toMatchObject({ kind: "confirmation-required" });
      expect(
        await h.authoring.commit(
          asked,
          {
            assessmentId: asked.gate.assessment.assessmentId,
            confirmationId: "confirmation:typed-preview",
          },
          signal,
          "agent",
        ),
      ).toMatchObject({ kind: "refused", reason: "preparation-changed" });
      expect(await abandonProjectAuthoringAttemptV1(h.authoring, asking)).toMatchObject({
        kind: "released",
      });
      // The same candidate with a passing check: equal apart from its checker candidate.
      const clean = await h.authoring.assess(request, signal);
      if (clean.kind !== "ready") throw new Error(JSON.stringify(clean));
      expect(basis.prepared).toEqual(clean.candidate.prepared);
      const comparable = (handoff: PreparedRevisionHandoffV1) => ({
        ...handoff,
        revision: handoff.revision.preparedId,
        facts: handoff.facts.projectFactSnapshotId,
        acceptedFacts: handoff.acceptedFacts?.projectFactSnapshotId,
        style:
          handoff.style === null
            ? null
            : { binding: handoff.style.binding, material: handoff.style.material },
      });
      expect(comparable(keptHandoff)).toEqual(
        comparable(h.preparation.preparedHandoff(clean.candidate.prepared)!),
      );
      await abandonProjectAuthoringAttemptV1(h.authoring, clean.candidate);
      // A client import no browser library serves (typed `any`: the harness installs no zod):
      // the link refuses in emission, so a type error beside it keeps nothing.
      const main = new TextDecoder().decode(
        t3jProjectSource(2).files.find((row) => row.path === "app/main.tsx")!.bytes,
      );
      const importing = (typeError: boolean) =>
        replacing(h.history, {
          "app/main.tsx":
            `// @ts-ignore\nimport { z } from ${JSON.stringify(unloadable)};\n` +
            main +
            `export function Shape(){ const n: number = ${typeError ? '"s"' : "1"}; ` +
            "return <p>{z.string().parse(String(n))}</p>; }\n",
        });
      let unkept: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      const counts = await chainCounts(async () => {
        unkept = await h.authoring.assess(
          { ...(await importing(true)), keepRefused: true },
          signal,
        );
      });
      expect(unkept).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TYPE_ERROR", repair: { params: { tsCode: 2322 } } }],
      });
      expect(unkept).not.toHaveProperty("basis");
      expect(counts).not.toHaveProperty("gate.chain.kept-refused");
      expect(await h.authoring.assess(await importing(false), signal)).toMatchObject({
        diagnostics: [{ code: "KST_CLIENT_COMPILE_FAILED" }],
      });
      // Served, the same type error is kept.
      unserved = false;
      const served = await h.authoring.assess(
        { ...(await importing(true)), keepRefused: true },
        signal,
      );
      expect(served).toMatchObject({ kind: "refused", basis: { handoff: { revision: {} } } });
      expect(
        await abandonProjectAuthoringAttemptV1(
          h.authoring,
          (served as { readonly basis: ProjectAuthoringBasisV1 }).basis,
        ),
      ).toMatchObject({ kind: "released" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("a batch prefix carries its tip's direct-module verdict, from a clean tip and from a refused one kept as a basis", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-direct-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-direct-session",
        walEpoch: "derivation-basis-direct-epoch",
        mode: "serving",
      });
      const h = await t5cHarness(file.history, { productionOwners: true });
      const signal = new AbortController().signal;
      const source = t3jProjectSource();
      const added: Record<string, string> = {
        "app/a.tsx": "export function A() {\n  return <p>a</p>;\n}\n",
        "app/b.tsx": "export function B() {\n  return <b>b</b>;\n}\n",
        "app/c.ts": "export function unused() {\n  return 1;\n}\nexport const c = 1;\n",
      };
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files,
              ...Object.entries(added).map(([path, text]) =>
                Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
              ),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      const accepted = h.history.accepted()!;
      const loaded = await h.history.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      const texts = new Map(
        loaded.material.source.files.map((row) => [row.path, new TextDecoder().decode(row.bytes)]),
      );
      type Entry = { readonly path: string; readonly tag: string; readonly value: string };
      // The fill service: a checked removal in `app/c.ts` beside one title per entry, so each
      // entry's module is direct and the batch partly direct.
      h.authoring.configureOperations!(
        Object.freeze<ProjectOperationsServiceV1>({
          execute: async (request, _signal, norm) => {
            const moduleAt = (path: string) => norm.files.find((row) => row.path === path)!.nf;
            const node = (path: string, pick: (node: NormNode) => boolean) => {
              const visit = (at: NormNode): NormNode | undefined =>
                pick(at) ? at : at.children.map(visit).find((found) => found !== undefined);
              return { kind: "node" as const, path, id: visit(moduleAt(path))!.id };
            };
            const outcome = applyNfOperationsV1({
              catalogRecords: NO_CATALOG_RECORDS_V1,
              files: norm.files,
              operations: [
                {
                  kind: "declaration.remove",
                  target: node(
                    "app/c.ts",
                    (at) => at.kind === "FuncDecl" && at.atoms[0] === "unused",
                  ),
                },
                ...(request.batch!.entries as unknown as readonly Entry[]).map((entry) => ({
                  kind: "jsx.property.set" as const,
                  target: node(
                    entry.path,
                    (at) => at.kind === "Element" && at.atoms[0] === entry.tag,
                  ),
                  name: "title",
                  valueExpression: entry.value,
                })),
              ],
            });
            if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
            return {
              kind: "applied",
              change: {
                kind: "source-change",
                version: 1,
                changes: await Promise.all(
                  outcome.changed.map(async (row) => ({
                    operation: "replace-source-unit",
                    path: row.path,
                    expectedContentHash: await sourceContentHash(E.encode(texts.get(row.path)!)),
                    source: E.encode(row.text),
                  })),
                ),
              },
              files: nfOutcomeWrittenSourcesV1(
                outcome,
                [...texts].map(([path, text]) => ({ path, source: text })),
              ),
              outcome,
              modules: [],
              covered: false,
              unqualified: false,
              libraryPaths: [],
              templates: [],
            } as never;
          },
        }),
      );
      const { change, derivationContext } = await replacing(h.history, { "app/a.tsx": null });
      const batch = (entries: readonly Entry[], basis?: ProjectAuthoringBasisV1) =>
        Object.freeze({
          kind: "project-operations" as const,
          fill: { snapshot: change.basis, batch: { entries } } as never,
          derivationContext,
          keepRefused: true,
          ...(basis === undefined ? {} : { derivationBasis: basis }),
        });
      const titled = { path: "app/a.tsx", tag: "p", value: '"tip"' };
      const next = { path: "app/b.tsx", tag: "b", value: '"next"' };
      const carried = (run: () => Promise<unknown>) =>
        chainCounts(run, ["nf.direct-modules.", "nf.kept-modules."]);
      // A clean tip: the next prefix normalizes only `app/b.tsx`.
      const tip = await h.authoring.assess(batch([titled]), signal);
      if (tip.kind !== "ready") throw new Error(JSON.stringify(tip));
      expect(keepProjectAuthoringAttemptV1(h.authoring, tip.candidate, () => {})).toBe(true);
      let chained: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      expect(
        await carried(async () => {
          chained = await h.authoring.assess(batch([titled, next], tip.candidate), signal);
        }),
      ).toEqual({ "nf.direct-modules.carried": 1, "nf.kept-modules.kept": 1 });
      if (chained?.kind !== "ready") throw new Error(JSON.stringify(chained));
      await abandonProjectAuthoringAttemptV1(h.authoring, chained.candidate);
      await abandonProjectAuthoringAttemptV1(h.authoring, tip.candidate);
      // A tip the checker refuses (a number title), kept as a basis: its verdict carries too.
      const numbered = { ...titled, value: "1" };
      const refused = await h.authoring.assess(batch([numbered]), signal);
      expect(refused).toMatchObject({ kind: "refused" });
      const basis = (refused as { readonly basis?: ProjectAuthoringBasisV1 }).basis!;
      expect(keepProjectAuthoringAttemptV1(h.authoring, basis, () => {})).toBe(true);
      let after: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      expect(
        await carried(async () => {
          after = await h.authoring.assess(batch([numbered, next], basis), signal);
        }),
      ).toEqual({ "nf.direct-modules.carried": 1, "nf.kept-modules.kept": 1 });
      expect(after).toMatchObject({ kind: "refused" });
      await abandonProjectAuthoringAttemptV1(h.authoring, basis);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("a chained check that holds closes the checker; after recovery the check from the accepted revision admits the change", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-held-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-held-session",
        walEpoch: "derivation-basis-held-epoch",
        mode: "serving",
      });
      let holdNext = false;
      const h = await t5cHarness(file.history, {
        productionOwners: true,
        // The checker process fails during the next check: the backend closes and it holds.
        checkerBackend: (backend) =>
          new Proxy(backend, {
            get(target, key) {
              if (key !== "prepare" || !holdNext) return Reflect.get(target, key, target);
              return async (...args: Parameters<InstalledCheckerVerdictBackendV1["prepare"]>) => {
                holdNext = false;
                await target.close();
                return target.prepare(...args);
              };
            },
          }),
      });
      const signal = new AbortController().signal;
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      const linked = (value: number) => `export function plain(){ return ${value}; }\n`;
      const tip = await h.authoring.assess(
        await replacing(h.history, { "app/linked.ts": linked(8) }),
        signal,
      );
      if (tip.kind !== "ready") throw new Error(JSON.stringify(tip));
      expect(keepProjectAuthoringAttemptV1(h.authoring, tip.candidate, () => {})).toBe(true);
      const next = await replacing(h.history, { "app/linked.ts": linked(9) });
      holdNext = true;
      let held: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      // Chained on the tip's candidate: no checker reset.
      expect(
        await chainCounts(async () => {
          held = await h.authoring.assess({ ...next, derivationBasis: tip.candidate }, signal);
        }),
      ).toEqual({ "gate.chain.extended": 1 });
      expect(held).toMatchObject({ kind: "held" });
      await abandonProjectAuthoringAttemptV1(h.authoring, tip.candidate);
      // The accepted proof went with the closed checker: recovery reopens it, as for any held check.
      expect(await h.authoring.assess(next, signal)).toMatchObject({
        kind: "cold-required",
        reason: "installed-checker-state-missing",
      });
      expect((await recoverT5cAccepted(h)).outcome.kind).toBe("recovered");
      const fresh = await h.authoring.assess(next, signal);
      if (fresh.kind !== "ready") throw new Error(JSON.stringify(fresh));
      expect(await h.authoring.commit(fresh.candidate, undefined, signal, "agent")).toMatchObject({
        kind: "accepted",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  test("an interpreted module edited by the tip and restored with only a stylesheet changed: the chained client equals the kept one, whose transition the audit does not compare", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-interpreted-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-interpreted-session",
        walEpoch: "derivation-basis-interpreted-epoch",
        mode: "serving",
      });
      const h = await t5cHarness(file.history, { productionOwners: true });
      const signal = new AbortController().signal;
      const counter = (value: number) =>
        '"use interpreter";\nimport { createSignal } from "solid-js";\n' +
        `export function Counter(){ const [n, setN] = createSignal(${value}); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }\n`;
      const source = t3jProjectSource();
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files,
              Object.freeze({
                path: "app/counter.tsx",
                kind: "module" as const,
                bytes: E.encode(counter(1)),
              }),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
      if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
      // The tip edits the interpreted module.
      const tip = await h.authoring.assess(
        await replacing(h.history, { "app/counter.tsx": counter(2) }),
        signal,
      );
      if (tip.kind !== "ready") throw new Error(JSON.stringify(tip));
      expect(keepProjectAuthoringAttemptV1(h.authoring, tip.candidate, () => {})).toBe(true);
      // Restored, with only the stylesheet changed: from the accepted revision the client is kept
      // with its own inbound transition; from the tip it is rebuilt equal to it. The audit
      // (KARST_REUSE_ASSERT) compares the client artifacts, not that transition.
      const styled = await replacing(h.history, {
        "app/counter.tsx": null,
        "app/styles.css": ".p-4 { padding: 2rem; }\n",
      });
      let chained: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
      expect(
        await chainCounts(async () => {
          chained = await h.authoring.assess({ ...styled, derivationBasis: tip.candidate }, signal);
        }),
      ).toEqual({ "gate.chain.extended": 1 });
      if (chained?.kind !== "ready") throw new Error(JSON.stringify(chained));
      await abandonProjectAuthoringAttemptV1(h.authoring, chained.candidate);
      const fresh = await h.authoring.assess(styled, signal);
      if (fresh.kind !== "ready") throw new Error(JSON.stringify(fresh));
      expect(fresh.candidate.prepared.preparedId).toBe(chained.candidate.prepared.preparedId);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  /**
   * A streamed source call's candidates at the authoring boundary, each a whole change from the
   * accepted revision as the project adapter builds it, chained as the coordinator chains them:
   * each takes the last clean (`ready`) one, kept, as its derivation basis, a refused or unchanged
   * one between them included. The audit
   * (KARST_REUSE_ASSERT) prepares every chained candidate from the accepted revision as well and
   * throws on a difference. Each seed is 3-6 candidates; a fixed sequence follows whose first
   * candidate holds a subset of a module's final exports, its dependent module unchanged.
   */
  test("seeded streamed candidates chained on their last clean one equal their preparations from the accepted revision, and the final commit an unstreamed one's", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-derivation-basis-generated-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "derivation-basis-generated-session",
        walEpoch: "derivation-basis-generated-epoch",
        mode: "serving",
      });
      const h = await t5cHarness(file.history, { productionOwners: true });
      const signal = new AbortController().signal;
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      expect(await h.authoring.commit(opening.candidate, undefined, signal, "agent")).toMatchObject(
        {
          kind: "accepted",
        },
      );
      const acceptedFiles = async () => {
        const accepted = h.history.accepted()!;
        const loaded = await h.history.loadAcceptedRevision({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        });
        if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
        return new Map(loaded.material.source.files.map((row) => [row.path, row.bytes]));
      };
      type Overlay = ReadonlyMap<string, string | null>;
      /** From the accepted revision: each path of `overlay` written, or removed (`null`). */
      const request = async (overlay: Overlay, restored: readonly string[] = []) => {
        const base = await acceptedFiles();
        const hash = (path: string) => sourceContentHash(base.get(path)!);
        const changes: SourceUnitChangeV1[] = [];
        // A path restored to its accepted bytes, as a candidate restoring every path sends it.
        for (const path of restored)
          changes.push({
            operation: "replace-source-unit",
            path,
            expectedContentHash: await hash(path),
            source: Uint8Array.from(base.get(path)!),
          });
        for (const [path, text] of overlay)
          changes.push(
            text === null
              ? { operation: "remove-source-unit", path, expectedContentHash: await hash(path) }
              : base.has(path)
                ? {
                    operation: "replace-source-unit",
                    path,
                    expectedContentHash: await hash(path),
                    source: E.encode(text),
                  }
                : { operation: "create-source-unit", path, source: E.encode(text) },
          );
        const successor = await t5cSuccessorRequest(h.history, 1);
        return Object.freeze({
          ...successor,
          change: Object.freeze({
            ...successor.change,
            changes: Object.freeze(changes as [SourceUnitChangeV1, ...SourceUnitChangeV1[]]),
          }),
        });
      };
      type Candidate = {
        readonly overlay: Overlay;
        readonly restored?: readonly string[];
        /** Its outcome from the accepted revision; `either`: ready or unchanged. */
        readonly expect: "ready" | "refused" | "either";
      };
      const drawn = new Set<number>();
      /** Seed `seed`'s candidates, over the accepted paths and modules `app/g<seed>-*.ts`. */
      const generated = async (seed: number): Promise<Candidate[]> => {
        let state = seed * 0x9e3779b1;
        const random = (bound: number) => {
          state = (state + 0x6d2b79f5) | 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) % bound;
        };
        const base = await acceptedFiles();
        const overlay = new Map<string, string | null>();
        /** Created modules nothing imports. */
        const created: string[] = [];
        let next = 0;
        let forward: number | undefined;
        const create = () => {
          const path = `app/g${seed}-${++next}.ts`;
          overlay.set(path, `export const g${next} = ${random(90)};\n`);
          created.push(path);
        };
        const candidates: Candidate[] = [];
        const count = 3 + random(4);
        for (let index = 0; index < count; index += 1) {
          // The module a forward reference imports arrives in the candidate after it.
          if (forward !== undefined)
            overlay.set(`app/g${seed}-t${forward}.ts`, `export const t${forward} = 1;\n`);
          forward = undefined;
          const operation = random(index === count - 1 ? 5 : 8);
          drawn.add(operation);
          const value = 100 + seed * 10 + index;
          if (operation === 1)
            overlay.set(
              "app/main.tsx",
              new TextDecoder().decode(
                t3jProjectSource(value).files.find((row) => row.path === "app/main.tsx")!.bytes,
              ),
            );
          else if (operation === 2 && base.has("app/linked.ts"))
            overlay.set(
              "app/linked.ts",
              random(2) === 0 ? null : `export function plain(){ return ${value}; }\n`,
            );
          // A path restored to its accepted text: absent from the change.
          else if (operation === 3 && ["app/main.tsx", "app/linked.ts"].some((p) => overlay.has(p)))
            overlay.delete(overlay.has("app/main.tsx") ? "app/main.tsx" : "app/linked.ts");
          else if (operation === 4 && created.length > 0) {
            const path = created[random(created.length)]!;
            if (random(2) === 0) {
              overlay.delete(path);
              created.splice(created.indexOf(path), 1);
            } else
              overlay.set(
                path,
                `export const g${path.slice(path.indexOf("-") + 1, -3)} = ${value};\n`,
              );
          } else if (operation === 5) {
            forward = ++next;
            overlay.set(
              `app/g${seed}-f${forward}.ts`,
              `import { t${forward} } from "./g${seed}-t${forward}";\nexport const f = t${forward};\n`,
            );
            candidates.push({ overlay: new Map(overlay), expect: "refused" });
            continue;
          } else if (operation === 6) {
            overlay.clear();
            created.length = 0;
            candidates.push({ overlay: new Map(), restored: ["app/main.tsx"], expect: "either" });
            continue;
          } else create();
          if (overlay.size === 0) create();
          candidates.push({ overlay: new Map(overlay), expect: "ready" });
        }
        return candidates;
      };
      const projected: Candidate[] = [
        "export const px = 1;\n",
        "export const px = 1;\nexport function py() { return px + 1; }\n",
      ].map((text) => ({
        overlay: new Map([
          ["app/pj.ts", text],
          ["app/pd.ts", 'import { px } from "./pj";\nexport const pd = px;\n'],
        ]),
        expect: "ready",
      }));
      for (let seed = 1; seed <= 9; seed += 1) {
        const candidates = seed <= 8 ? await generated(seed) : projected;
        // The unstreamed preparation of the final files, before the call keeps anything.
        const fresh = await h.authoring.assess(await request(candidates.at(-1)!.overlay), signal);
        if (fresh.kind !== "ready") throw new Error(JSON.stringify(fresh));
        await abandonProjectAuthoringAttemptV1(h.authoring, fresh.candidate);
        let tip: ProjectAuthoringCandidateV2 | undefined;
        for (const [index, candidate] of candidates.entries()) {
          const given = await request(candidate.overlay, candidate.restored);
          let assessed: Awaited<ReturnType<typeof h.authoring.assess>> | undefined;
          const counts = await chainCounts(async () => {
            assessed = await h.authoring.assess(
              tip === undefined ? given : { ...given, derivationBasis: tip },
              signal,
            );
          });
          const outcome = assessed!;
          const at = `seed ${seed} candidate ${index}: ${outcome.kind}`;
          expect(counts, at).toEqual(tip === undefined ? {} : { "gate.chain.extended": 1 });
          expect(
            candidate.expect === "either" ? ["ready", "unchanged"] : [candidate.expect],
            at,
          ).toContain(outcome.kind);
          // A ready successor replaces the tip; any other leaves it.
          if (outcome.kind !== "ready") continue;
          if (tip !== undefined) await abandonProjectAuthoringAttemptV1(h.authoring, tip);
          tip = outcome.candidate;
          expect(
            keepProjectAuthoringAttemptV1(h.authoring, tip, () => {}),
            at,
          ).toBe(true);
        }
        // The save adopts the final candidate and commits it.
        expect(takeKeptProjectAuthoringAttemptV1(h.authoring, tip!), `seed ${seed}`).toBe(true);
        expect(tip!.prepared.preparedId).toBe(fresh.candidate.prepared.preparedId);
        expect(tip!.gate.assessment.assessmentId).toBe(
          fresh.candidate.gate.assessment.assessmentId,
        );
        expect(await h.authoring.commit(tip!, undefined, signal, "agent")).toMatchObject({
          kind: "accepted",
        });
      }
      // Every kind drawn: creates, replaces, a removal, restores, a forward reference, and a
      // candidate restoring every path.
      expect([...drawn].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);
});

// `type-check-beside-owner-preparation.md`: a successor's check starts before owner preparation.
// Each case runs with the check's reply arriving before and after owner preparation ends, and the
// agent sees the same rows either way.
describe("a check started before owner preparation", () => {
  type Order = "check-first" | "owner-first";
  const ORDERS: readonly Order[] = ["check-first", "owner-first"];
  /** One user refusal of owner preparation, injected. */
  const OWNER_ROW = Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
    fault: "user" as const,
    file: "app/main.tsx",
    message: "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: injected owner refusal",
    repair: Object.freeze({
      id: "choose-supported-execution-profile" as const,
      params: Object.freeze({ reason: "unsupported-construct", binding: "App" }),
    }),
  });
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
  };
  /** The step's order and injections, and what the backend and owners saw. */
  const control = {
    order: "check-first" as Order,
    ownerRefusal: false,
    held: false,
    abort: undefined as AbortController | undefined,
    events: [] as string[],
    abandons: 0,
    prepares: 0,
    replied: deferred(),
    ownerDone: deferred(),
    /** A real attempt's work, for the injected hold. */
    work: undefined as unknown,
  };
  type Injected = Partial<Pick<typeof control, "ownerRefusal" | "held" | "abort">>;
  const configure = (order: Order, injected: Injected) =>
    Object.assign(control, {
      order,
      ownerRefusal: false,
      held: false,
      abort: undefined,
      events: [],
      abandons: 0,
      prepares: 0,
      replied: deferred(),
      ownerDone: deferred(),
      ...injected,
    });
  let root: string;
  let h: Awaited<ReturnType<typeof t5cHarness>>;
  const signal = new AbortController().signal;
  const linked = (body: string) => `export function plain()${body}\n`;
  const clean = (value: number) => ({ "app/linked.ts": linked(`: number { return ${value}; }`) });
  const typeError = { "app/linked.ts": linked(': string { return "s"; }') };
  /** The accepted revision's `app/extra.ts` says 1; a tip's says 2. */
  const extra = { "app/extra.ts": "export const extra = 2;\n" };
  const counted = ["gate.checker.early.", "gate.chain.", "installed-checker.queried-paths"];
  const heldRow = Object.freeze({
    code: "KST_TYPE_CHECKER_FAILED" as const,
    fault: "system" as const,
    message: "injected checker hold",
    tsCode: 0,
    repair: Object.freeze({
      id: "fix-verdict-lane-config" as const,
      params: Object.freeze({ tsCode: 0 }),
    }),
  });

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "karst-early-check-"));
    const file = createFileAcceptedProjectHistory(root, {
      sessionId: "early-check-session",
      walEpoch: "early-check-epoch",
      mode: "serving",
    });
    h = await t5cHarness(file.history, {
      productionOwners: true,
      checkerBackend: (backend) =>
        new Proxy(backend, {
          get(target, key) {
            if (key === "prepare")
              return async (...args: Parameters<InstalledCheckerVerdictBackendV1["prepare"]>) => {
                control.events.push("check");
                control.prepares += 1;
                // A held check, as a backend that sent its queries and lost its process.
                if (control.held) args[0].onSent?.();
                const result = control.held
                  ? Object.freeze({
                      kind: "held" as const,
                      diagnostics: Object.freeze([heldRow]),
                      work: control.work as never,
                    })
                  : await target.prepare(...args);
                control.work = result.work;
                if (control.order === "owner-first") await control.ownerDone.promise;
                control.events.push("reply");
                control.replied.resolve();
                return result;
              };
            if (key === "settle")
              return (...args: Parameters<InstalledCheckerVerdictBackendV1["settle"]>) => {
                if (args[1] === "abandoned") control.abandons += 1;
                return target.settle(...args);
              };
            return Reflect.get(target, key, target);
          },
        }),
      owners: (inner) =>
        Object.freeze({
          ...inner,
          async prepareAffected(
            ...args: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>
          ) {
            control.events.push("owner");
            let result: Awaited<ReturnType<NonNullable<typeof inner.prepareAffected>>>;
            if (control.abort !== undefined && args[0].audit !== true) {
              control.abort.abort();
              result = Object.freeze({ kind: "cancelled" as const });
            } else if (control.ownerRefusal) {
              result = Object.freeze({
                kind: "refused" as const,
                diagnostics: [OWNER_ROW] as const,
              });
            } else {
              result = await inner.prepareAffected!(...args);
            }
            if (control.order === "check-first" && control.events.includes("check"))
              await control.replied.promise;
            control.events.push("owner-done");
            control.ownerDone.resolve();
            return result;
          },
        }),
    });
    const source = t3jProjectSource();
    const opening = await h.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            ...source.files,
            Object.freeze({
              path: "app/extra.ts",
              kind: "module" as const,
              bytes: E.encode("export const extra = 1;\n"),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: h.openingContext,
      }),
      signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
    // `app/main.tsx` returns `plain()` as a number, so a string `plain` is a type error there.
    const main =
      'import { plain } from "./linked";\n' +
      new TextDecoder().decode(
        t3jProjectSource(2).files.find((row) => row.path === "app/main.tsx")!.bytes,
      ) +
      "export function shown(): number { return plain(); }\n";
    const based = await h.authoring.assess(
      await replacing(h.history, { "app/main.tsx": main, ...clean(8) }),
      signal,
    );
    if (based.kind !== "ready") throw new Error(JSON.stringify(based));
    const committed = await h.authoring.commit(based.candidate, undefined, signal, "agent");
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
  }, 300_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** One successor step in `order`, from `basis` when given. */
  async function step(
    texts: Record<string, string>,
    order: Order,
    injected: Injected = {},
    basis?: ProjectAuthoringBasisV1,
  ) {
    configure(order, injected);
    const request = await replacing(h.history, texts);
    let assessed!: Awaited<ReturnType<typeof h.authoring.assess>>;
    const counts = await chainCounts(async () => {
      assessed = await h.authoring.assess(
        { ...request, ...(basis === undefined ? {} : { derivationBasis: basis }) },
        injected.abort?.signal ?? signal,
      );
    }, counted);
    return {
      assessed,
      counts,
      events: [...control.events],
      abandons: control.abandons,
      prepares: control.prepares,
    };
  }
  /** The ready candidate's prepared id; the candidate is abandoned. */
  async function readyId(run: Awaited<ReturnType<typeof step>>) {
    if (run.assessed.kind !== "ready") throw new Error(JSON.stringify(run.assessed));
    await abandonProjectAuthoringAttemptV1(h.authoring, run.assessed.candidate);
    return run.assessed.candidate.prepared.preparedId;
  }
  /** What the agent sees of a step that is not ready. */
  const rows = (run: Awaited<ReturnType<typeof step>>) =>
    JSON.stringify("diagnostics" in run.assessed ? run.assessed.diagnostics : run.assessed.kind);

  test("the check is sent before owner preparation's first step and its verdict is adopted", async () => {
    const ids: string[] = [];
    for (const order of ORDERS) {
      const run = await step(clean(9), order);
      expect(run.events.slice(0, 2)).toEqual(["check", "owner"]);
      expect(run.counts).toEqual({
        "gate.checker.early.adopted": 1,
        "installed-checker.queried-paths": 2,
      });
      ids.push(await readyId(run));
    }
    expect(ids[1]).toBe(ids[0]);
  }, 120_000);

  test("a type error refuses with the checker's rows; with an owner refusal, with the owner's rows alone", async () => {
    for (const ownerRefusal of [false, true]) {
      const seen: string[] = [];
      for (const order of ORDERS) {
        const run = await step(typeError, order, { ownerRefusal });
        expect(run.assessed).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: ownerRefusal ? OWNER_ROW.code : "KST_TYPE_ERROR" }],
        });
        if (!("diagnostics" in run.assessed)) throw new Error("diagnostics required");
        expect(run.assessed.diagnostics).toHaveLength(1);
        expect(run.counts).toEqual({
          [ownerRefusal
            ? "gate.checker.early.settled-after-owner-exit"
            : "gate.checker.early.adopted"]: 1,
          "installed-checker.queried-paths": 2,
        });
        seen.push(rows(run));
      }
      expect(seen[1]).toBe(seen[0]);
    }
  }, 120_000);

  test("an owner refusal or a cancellation abandons a passing early check once; the next step finds no pending candidate", async () => {
    for (const exit of ["refused", "cancelled"] as const) {
      const seen: string[] = [];
      for (const order of ORDERS) {
        const run = await step(
          clean(10),
          order,
          exit === "refused" ? { ownerRefusal: true } : { abort: new AbortController() },
        );
        expect(run.assessed.kind).toBe(exit);
        expect(run.abandons).toBe(1);
        expect(run.counts).toEqual({
          "gate.checker.early.settled-after-owner-exit": 1,
          "installed-checker.queried-paths": 2,
        });
        seen.push(rows(run));
        await readyId(await step(clean(11), order));
      }
      expect(seen[1]).toBe(seen[0]);
    }
  }, 120_000);

  test("a held check holds", async () => {
    const seen: string[] = [];
    for (const order of ORDERS) {
      const run = await step(clean(12), order, { held: true });
      expect(run.assessed).toMatchObject({
        kind: "held",
        diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", message: "injected checker hold" }],
      });
      seen.push(rows(run));
    }
    expect(seen[1]).toBe(seen[0]);
    await readyId(await step(clean(12), "check-first"));
  }, 120_000);

  test("changed targets discard the early check and check again from the accepted revision: the same candidate", async () => {
    const adopted = await readyId(await step(clean(13), "check-first"));
    for (const order of ORDERS) {
      earlyTargets.changed = true;
      try {
        const run = await step(clean(13), order);
        expect(run.prepares).toBe(2);
        expect(run.abandons).toBe(1);
        expect(run.counts).toEqual({
          "gate.checker.early.targets-changed": 1,
          "installed-checker.queried-paths": 4,
        });
        expect(await readyId(run)).toBe(adopted);
      } finally {
        earlyTargets.changed = false;
      }
    }
  }, 120_000);

  test("a held check with changed targets holds: it is not checked again", async () => {
    const seen: string[] = [];
    for (const order of ORDERS) {
      earlyTargets.changed = true;
      try {
        const run = await step(clean(12), order, { held: true });
        expect(run.prepares).toBe(1);
        expect(run.counts["gate.checker.early.adopted"]).toBe(1);
        expect(run.assessed).toMatchObject({
          kind: "held",
          diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", message: "injected checker hold" }],
        });
        seen.push(rows(run));
      } finally {
        earlyTargets.changed = false;
      }
    }
    expect(seen[1]).toBe(seen[0]);
    await readyId(await step(clean(12), "check-first"));
  }, 120_000);

  test("on a tip, changed targets discard the early chained check and check again from the accepted revision: the same candidate, and the tip never commits", async () => {
    const texts = { ...clean(16), ...extra };
    const direct = await readyId(await step(texts, "check-first"));
    for (const order of ORDERS) {
      const tip = await step({ ...clean(17), ...extra }, "check-first");
      if (tip.assessed.kind !== "ready") throw new Error(JSON.stringify(tip.assessed));
      const kept = tip.assessed.candidate;
      expect(keepProjectAuthoringAttemptV1(h.authoring, kept, () => {})).toBe(true);
      earlyTargets.changed = true;
      let run: Awaited<ReturnType<typeof step>>;
      try {
        run = await step(texts, order, {}, kept);
      } finally {
        earlyTargets.changed = false;
      }
      expect(run.prepares).toBe(2);
      // The early check superseded the tip's checker candidate; its own is abandoned.
      expect(run.abandons).toBe(1);
      expect(run.counts).toMatchObject({
        "gate.chain.extended": 1,
        "gate.checker.early.targets-changed": 1,
      });
      expect(run.counts).not.toHaveProperty("gate.checker.early.adopted");
      expect(await readyId(run)).toBe(direct);
      expect(await h.authoring.commit(kept as never, undefined, signal, "agent")).toMatchObject({
        kind: "refused",
        reason: "preparation-changed",
      });
    }
  }, 300_000);

  test("on a tip: an adopted chained check queries the late check's paths; after an owner refusal the tip never commits and its next successor checks from the accepted revision", async () => {
    const tip = async () => {
      const run = await step({ ...clean(14), ...extra }, "check-first");
      if (run.assessed.kind !== "ready") throw new Error(JSON.stringify(run.assessed));
      expect(keepProjectAuthoringAttemptV1(h.authoring, run.assessed.candidate, () => {})).toBe(
        true,
      );
      return run.assessed.candidate;
    };
    const first = await tip();
    const chained = await step({ ...clean(15), ...extra }, "check-first", {}, first);
    // From the tip only `app/linked.ts` changed: it and its importer are queried.
    expect(chained.counts).toEqual({
      "gate.chain.extended": 1,
      "gate.checker.early.adopted": 1,
      "installed-checker.queried-paths": 2,
    });
    const chainedId = await readyId(chained);
    await abandonProjectAuthoringAttemptV1(h.authoring, first);
    const seen: string[] = [];
    for (const order of ORDERS) {
      // A refused successor took the tip's checker candidate with its own: the tip never commits.
      const kept = await tip();
      const refused = await step({ ...clean(15), ...extra }, order, { ownerRefusal: true }, kept);
      expect(refused.assessed).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: OWNER_ROW.code }],
      });
      expect(refused.abandons).toBe(1);
      seen.push(rows(refused));
      expect(await h.authoring.commit(kept as never, undefined, signal, "agent")).toMatchObject({
        kind: "refused",
        reason: "preparation-changed",
      });
      // After the same refusal, a tip's next successor checks from the accepted revision (the
      // three paths changed from it) and is the candidate the chained step was.
      const basis = await tip();
      await step({ ...clean(15), ...extra }, order, { ownerRefusal: true }, basis);
      const next = await step({ ...clean(15), ...extra }, order, {}, basis);
      expect(next.counts).toEqual({
        "gate.chain.extended": 1,
        "gate.checker.early.adopted": 1,
        "installed-checker.queried-paths": 3,
      });
      expect(await readyId(next)).toBe(chainedId);
      await abandonProjectAuthoringAttemptV1(h.authoring, basis);
    }
    expect(seen[1]).toBe(seen[0]);
  }, 300_000);
});

// A mapping in `app/data.ts` takes its view's key from `app/view.tsx`, which it does not import: a
// key edit there, beside a touched `app/data.ts`, moves the mapping's check target. Both modules
// own targets of the accepted revision.
describe("an early check beside optimistic targets", () => {
  let root: string;
  let h: Awaited<ReturnType<typeof t5cHarness>>;
  const signal = new AbortController().signal;
  const counted = ["gate.checker.early.", "gate.chain."];
  const DATA =
    'import { action, query } from "@solidjs/router";\n' +
    'import { withOptimism } from "karst/reactive-data";\n' +
    'async function save(id: number, title: string) { "use server"; return { id }; }\n' +
    'async function read(): Promise<{ id: number; nb: number; num: number; no: string; title: string }[]> { "use server"; return []; }\n' +
    'export const rows = query(read, "rows");\n' +
    'export const write = withOptimism(action(save, "save"), { updates: [{ query: rows, args: (_args) => [], predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }] }] });\n' +
    'async function readOthers(): Promise<{ id: number; num: number }[]> { "use server"; return []; }\n' +
    'export const others = query(readOthers, "others");\n';
  /**
   * `app/others.tsx`: its own server query, and with `key` a view of `others` keyed by it; the
   * accepted revision holds no view. The query makes an edit of the module derive its targets again.
   */
  const OTHERS =
    'import { query } from "@solidjs/router";\n' +
    'async function ping() { "use server"; return 1; }\n' +
    'export const pinged = query(ping, "ping");\n';
  const othersView = (key: string) =>
    OTHERS +
    'import { createOptimisticView } from "karst/reactive-data";\n' +
    'import { others } from "./data";\n' +
    "export function Others() {\n" +
    `  return createOptimisticView(others, () => [], { key: "${key}" });\n` +
    "}\n";
  const view = (key: string) =>
    'import { createOptimisticView } from "karst/reactive-data";\n' +
    'import { rows } from "./data";\n' +
    "export function Rows() {\n" +
    `  return createOptimisticView(rows, () => [], { key: "${key}" });\n` +
    "}\n";
  /** `app/view.tsx` keyed by `key`, and `app/data.ts` touched so that its targets derive again. */
  const keyed = (key: string) => ({
    "app/view.tsx": view(key),
    "app/data.ts": `${DATA}// ${key}\n`,
  });

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "karst-early-targets-"));
    const file = createFileAcceptedProjectHistory(root, {
      sessionId: "early-targets-session",
      walEpoch: "early-targets-epoch",
      mode: "serving",
    });
    h = await t5cHarness(file.history, { productionOwners: true });
    const source = t3jProjectSource();
    const opening = await h.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            ...source.files,
            Object.freeze({ path: "app/data.ts", kind: "module" as const, bytes: E.encode(DATA) }),
            Object.freeze({
              path: "app/view.tsx",
              kind: "module" as const,
              bytes: E.encode(view("id")),
            }),
            Object.freeze({
              path: "app/others.tsx",
              kind: "module" as const,
              bytes: E.encode(OTHERS),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: h.openingContext,
      }),
      signal,
    );
    if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
    const opened = await h.authoring.commit(opening.candidate, undefined, signal, "agent");
    if (opened.kind !== "accepted") throw new Error(JSON.stringify(opened));
  }, 300_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  async function step(texts: Record<string, string>, basis?: ProjectAuthoringBasisV1) {
    earlyTargets.supplied = undefined;
    const request = await replacing(h.history, texts);
    let assessed!: Awaited<ReturnType<typeof h.authoring.assess>>;
    const counts = await chainCounts(async () => {
      assessed = await h.authoring.assess(
        { ...request, ...(basis === undefined ? {} : { derivationBasis: basis }) },
        signal,
      );
    }, counted);
    return { assessed, counts, supplied: earlyTargets.supplied };
  }
  const outcome = async (run: Awaited<ReturnType<typeof step>>) => {
    if (run.assessed.kind !== "ready")
      return JSON.stringify(
        "diagnostics" in run.assessed ? run.assessed.diagnostics : run.assessed.kind,
      );
    await abandonProjectAuthoringAttemptV1(h.authoring, run.assessed.candidate);
    return run.assessed.candidate.prepared.preparedId;
  };

  const main = {
    "app/main.tsx": `${new TextDecoder().decode(t3jProjectSource().files[0]!.bytes)}// main\n`,
  };
  const rosterOf = (supplied: unknown) =>
    (supplied as readonly { path: string; targets: readonly { targetId: string }[] }[]).map(
      (row) => [row.path, row.targets.map((target) => target.targetId)],
    );

  test("a change to a module owning accepted targets checks after owner preparation: a moved mapping target refuses, a moved site is admitted, and the checker stays open", async () => {
    // Key "no" is a string; the mapping's key is a number.
    const refused = await step(keyed("no"));
    expect(refused.assessed).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
          repair: { params: { reason: "field-type", field: "key" } },
        },
      ],
    });
    expect(refused.counts).toEqual({ "gate.checker.early.declined": 1 });
    // Key "num" moves the view's site past the accepted one's end.
    const moved = await step(keyed("num"));
    expect(moved.counts).toEqual({ "gate.checker.early.declined": 1 });
    expect(moved.assessed.kind).toBe("ready");
    await outcome(moved);
    const next = await step(main);
    expect(next.counts).toEqual({ "gate.checker.early.adopted": 1 });
    expect(next.assessed.kind).toBe("ready");
    await outcome(next);
  }, 300_000);

  test("on a tip, a change to a module owning only the tip's targets checks after owner preparation", async () => {
    // The tip creates a view of `others`; the chained step moves its site, which the accepted
    // revision's targets do not name.
    const tip = await step({ "app/others.tsx": othersView("id") });
    if (tip.assessed.kind !== "ready") throw new Error(JSON.stringify(tip.assessed));
    const kept = tip.assessed.candidate;
    expect(keepProjectAuthoringAttemptV1(h.authoring, kept, () => {})).toBe(true);
    const chained = await step({ "app/others.tsx": othersView("num") }, kept);
    expect(chained.counts).toEqual({
      "gate.chain.extended": 1,
      "gate.checker.early.declined": 1,
    });
    expect(chained.assessed.kind).toBe("ready");
    await outcome(chained);
    await abandonProjectAuthoringAttemptV1(h.authoring, kept);
  }, 300_000);

  test("an early check is asked to adopt the targets owner preparation derived", async () => {
    const run = await step(main);
    expect(run.counts).toEqual({ "gate.checker.early.adopted": 1 });
    expect(rosterOf(run.supplied)).toEqual([
      ["app/data.ts", ["app/data.ts:root.5.1.0.0.0"]],
      ["app/main.tsx", []],
      ["app/others.tsx", []],
      ["app/view.tsx", ["view:app/view.tsx:root.2.2.0.0"]],
    ]);
    expect(run.assessed.kind).toBe("ready");
    await outcome(run);
  }, 300_000);
});

/**
 * Skip rule: an affected owner pass whose paths match no owner criterion carries the predecessor's
 * compile witness, with its optimistic mappings and targets. Each shape below edits only a module
 * the optimistic census reads (the view's module, an alias or a barrel on the view's vehicle path)
 * and compares the warm verdict, diagnostics and kept mapping ids with a cold opening of the same
 * source.
 */
describe("an edit of a module the optimistic census reads equals a cold opening", () => {
  const signal = new AbortController().signal;
  const DATA =
    'import { action, query } from "@solidjs/router";\n' +
    'import { withOptimism } from "karst/reactive-data";\n' +
    'async function save(id: number, title: string) { "use server"; return { id }; }\n' +
    'async function read(): Promise<{ id: number; nb: number; num: number; no: string; title: string }[]> { "use server"; return []; }\n' +
    'export const rows = query(read, "rows");\n' +
    'export const write = withOptimism(action(save, "save"), { updates: [{ query: rows, args: (_args) => [], predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }] }] });\n' +
    'async function readOthers(): Promise<{ id: number; num: number }[]> { "use server"; return []; }\n' +
    'export const others = query(readOthers, "others");\n';
  const view = (from: string, name: string, key = "id") =>
    'import { createOptimisticView } from "karst/reactive-data";\n' +
    `import { ${name} } from "${from}";\n` +
    "export function Rows() {\n" +
    `  return createOptimisticView(${name}, () => [], { key: "${key}" });\n` +
    "}\n";
  const alias = (declaration: string) =>
    'import { rows, others } from "./data";\n' +
    `${declaration}\nexport const pair = [rows, others];\n`;
  const ALIAS = alias("export const list = rows;");
  const BARREL = 'export { list } from "./alias";\n';

  async function opened(files: Record<string, string>) {
    const root = mkdtempSync(join(tmpdir(), "karst-optimistic-census-"));
    const file = createFileAcceptedProjectHistory(root, {
      sessionId: "optimistic-census-session",
      walEpoch: "optimistic-census-epoch",
      mode: "serving",
    });
    const h = await t5cHarness(file.history, { productionOwners: true });
    const source = t3jProjectSource();
    const assessed = await h.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: Object.freeze({
          ...source,
          files: Object.freeze([
            ...source.files,
            ...Object.entries(files).map(([path, text]) =>
              Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: h.openingContext,
      }),
      signal,
    );
    return { root, h, assessed };
  }
  /** The verdict, its diagnostics, and a ready candidate's optimistic mappings. */
  const verdictOf = async (
    h: Awaited<ReturnType<typeof t5cHarness>>,
    assessed: Awaited<ReturnType<typeof h.authoring.assess>>,
  ) => {
    if (assessed.kind !== "ready")
      return {
        kind: assessed.kind,
        diagnostics: "diagnostics" in assessed ? assessed.diagnostics : [],
      };
    const witness = h.preparation.preparedHandoff(assessed.candidate.prepared)?.facts.ownerOutputs
      .client.nativeSolidDataProjection;
    if (witness === undefined) throw new Error("a ready candidate without its compile witness");
    const mappings = optimisticMappingsOfCompileWitness(witness);
    await abandonProjectAuthoringAttemptV1(h.authoring, assessed.candidate);
    return { kind: "ready", mappings };
  };

  const cases: readonly (readonly [
    name: string,
    base: Record<string, string>,
    edit: Record<string, string>,
    expected: string,
  ])[] = [
    ...(["no", "nb", "num"] as const).map(
      (key) =>
        [
          `the view's key edited to "${key}"`,
          { "app/data.ts": DATA, "app/view.tsx": view("./data", "rows") },
          { "app/view.tsx": view("./data", "rows", key) },
          key === "no" ? "field-type" : "ready",
        ] as const,
    ),
    ...([false, true] as const).flatMap((barrel) => {
      const base = {
        "app/data.ts": DATA,
        "app/alias.ts": ALIAS,
        "app/view.tsx": view(barrel ? "./barrel" : "./alias", "list"),
        ...(barrel ? { "app/barrel.ts": BARREL } : {}),
      };
      const via = barrel ? "through a barrel" : "directly";
      return [
        [
          `an alias the view reads ${via} gains a type annotation`,
          base,
          { "app/alias.ts": alias("export const list: typeof rows = rows;") },
          "unsupported-query-vehicle",
        ],
        [
          `an alias the view reads ${via} names another query`,
          base,
          { "app/alias.ts": alias("export const list = others;") },
          "unsupported-query-vehicle",
        ],
      ] as const;
    }),
  ];
  test.each(cases)(
    "%s",
    async (_name, base, edit, expected) => {
      const accepted = await opened(base);
      const cold = await opened({ ...base, ...edit });
      try {
        if (accepted.assessed.kind !== "ready") throw new Error(JSON.stringify(accepted.assessed));
        const committed = await accepted.h.authoring.commit(
          accepted.assessed.candidate,
          undefined,
          signal,
          "agent",
        );
        if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
        const warm = await accepted.h.authoring.assess(
          await replacing(accepted.h.history, edit),
          signal,
        );
        const warmVerdict = await verdictOf(accepted.h, warm);
        const coldVerdict = await verdictOf(cold.h, cold.assessed);
        expect(warmVerdict).toEqual(coldVerdict);
        if (expected === "ready") expect(coldVerdict.kind).toBe("ready");
        else
          expect(coldVerdict).toMatchObject({
            kind: "refused",
            diagnostics: [
              {
                code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
                repair: { params: { reason: expected } },
              },
            ],
          });
      } finally {
        rmSync(accepted.root, { recursive: true, force: true });
        rmSync(cold.root, { recursive: true, force: true });
      }
    },
    300_000,
  );
});

describe("a Router action over an evaluated server-module export", () => {
  test("is admitted and prepares whole", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-evaluated-action-"));
    try {
      const file = createFileAcceptedProjectHistory(root, {
        sessionId: "evaluated-action-session",
        walEpoch: "evaluated-action-epoch",
        mode: "serving",
      });
      const h = await t5cHarness(file.history, { productionOwners: true });
      const source = t3jProjectSource();
      const module = (path: string, text: string) =>
        Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
      const opening = await h.authoring.assess(
        Object.freeze({
          kind: "project-opening" as const,
          source: Object.freeze({
            ...source,
            files: Object.freeze([
              ...source.files,
              // `save` is evaluated: its initializer is a call, typed by the export's annotation.
              module(
                "app/server.ts",
                '"use server";\n' +
                  "function decorate(inner: (id: number) => Promise<number>) {\n" +
                  "  return async (id: number, title: string): Promise<{ id: number }> => ({ id: await inner(id) });\n" +
                  "}\n" +
                  "export const save: (id: number, title: string) => Promise<{ id: number }> = decorate(\n" +
                  "  async (id: number): Promise<number> => id,\n" +
                  ");\n",
              ),
              module(
                "app/write.ts",
                'import { action } from "@solidjs/router";\n' +
                  'import { save } from "./server";\n' +
                  'export const write = action(save, "save");\n',
              ),
            ]),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: h.openingContext,
        }),
        new AbortController().signal,
      );
      if (opening.kind !== "ready") throw new Error(JSON.stringify(opening));
      // `write` binds the operation reference of the export itself: its callable is `save`'s
      // declaration in `app/server.ts`.
      const client = h.preparation.preparedHandoff(opening.candidate.prepared)?.facts.ownerOutputs
        .client;
      const reference = client?.admittedServerReferences?.references.find(
        (row) => row.transport === "operation" && row.modulePath === "app/server.ts",
      );
      expect(reference).toMatchObject({
        callableId: "app/server.ts#save",
        modulePath: "app/server.ts",
        exportName: "save",
      });
      expect(
        client?.nativeRouterActions?.roots.find((root) => root.modulePath === "app/write.ts"),
      ).toMatchObject({
        exportName: "write",
        sourceKind: "named",
        serverReferenceId: reference!.serverReferenceId,
      });
      await abandonProjectAuthoringAttemptV1(h.authoring, opening.candidate);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);
});
