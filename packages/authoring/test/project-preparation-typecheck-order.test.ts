// Speculative emission through the real authoring host: a type error never
// reaches delivery publication or accepted history, and staged style is discarded.
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "@karst/style-engine/catalog-style-contract";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextEncoder as NodeTextEncoder } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { asReleaseImageId } from "@karst/atlas";
import {
  ecosystemCandidateIdentityOf,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import {
  abandonProjectAuthoringAttemptV1,
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  keepProjectAuthoringAttemptV1,
  openFileAcceptedProjectHistory,
  SolidCatalogSurface,
  type AcceptedProjectRevisionV3,
  type NativeAcceptedProjectHistory,
  type ProjectInstalledCheckerBackendSelectorV1,
} from "@karst/authoring/project-session";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "@karst/style-engine/cold-style-runtime";
import { productionStyleEngineAuthority } from "@karst/style-engine/project-authority";

import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type { SourceUnitChangeV1 } from "../src/project-source-change.js";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { createProjectAuthoringHostV2 } from "../../project-service/src/project-authoring-host.js";
import { createFinalProjectPublicationBuilderV2 } from "../../project-service/src/project-delivery-materializer.js";
import { createFsEcosystemMaterialStore } from "../../project-service/src/ecosystem-material.js";
import { createInstalledCheckerSelectionOwnerV1 } from "../../project-service/src/installed-checker-selection.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_INSTALLED_RUNTIME_AUTHORITY,
} from "../../project-service/test/project-dependencies-fixture.js";
import { ecosystemGraphIdentity } from "../../project-service/src/project-dependencies.js";

/**
 * Ordered generation and verdict boundaries observed across one test, plus the
 * next injected client-emission fault (consumed by one emission call).
 */
const events = vi.hoisted(() => ({
  log: [] as string[],
  /** Decoded bytes of every published client module or addressed owner, in emission order. */
  published: [] as string[],
  fault: undefined as
    | { readonly kind: "throw" }
    | { readonly kind: "abort"; readonly controller: AbortController }
    | undefined,
  /** Closes the last created checker backend, as a lost checker process does. */
  closeChecker: undefined as (() => unknown) | undefined,
}));

vi.mock("../src/client-revision-core.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client-revision-core.js")>();
  const faulted = (event: string) => {
    events.log.push(event);
    const fault = events.fault;
    events.fault = undefined;
    if (fault?.kind === "throw") throw new Error("injected client emission failure");
    if (fault?.kind === "abort") fault.controller.abort("injected cancellation during emission");
  };
  return {
    ...actual,
    async emitPreparedClientRevisionClaimOwnerV1(
      ...args: Parameters<typeof actual.emitPreparedClientRevisionClaimOwnerV1>
    ) {
      faulted("client-emit:image");
      return actual.emitPreparedClientRevisionClaimOwnerV1(...args);
    },
    async emitPreparedClientRevisionClaimPartitionV1(
      ...args: Parameters<typeof actual.emitPreparedClientRevisionClaimPartitionV1>
    ) {
      faulted(`client-emit:${args[0].path}`);
      const owner = await actual.emitPreparedClientRevisionClaimPartitionV1(...args);
      if (!("kind" in owner)) events.published.push(new TextDecoder().decode(owner.authorityBytes));
      return owner;
    },
  };
});

vi.mock("../src/publish.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/publish.js")>();
  return {
    ...actual,
    async buildPartitionedVersionArtifact(
      ...args: Parameters<typeof actual.buildPartitionedVersionArtifact>
    ) {
      events.log.push("server-artifact");
      return actual.buildPartitionedVersionArtifact(...args);
    },
  };
});

vi.mock("../src/project-executable-projection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/project-executable-projection.js")>();
  return {
    ...actual,
    async projectExecutableProjectionV1(
      ...args: Parameters<typeof actual.projectExecutableProjectionV1>
    ) {
      events.log.push(
        `analysis:${args[0].derivedProject.files.map((file) => file.path).join(",")}`,
      );
      return actual.projectExecutableProjectionV1(...args);
    },
  };
});

vi.mock("@karst/style-engine/cold-style-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/style-engine/cold-style-runtime")>();
  return {
    ...actual,
    createPinnedColdStyleRuntime(...args: Parameters<typeof actual.createPinnedColdStyleRuntime>) {
      const runtime = actual.createPinnedColdStyleRuntime(...args);
      return {
        ...runtime,
        discardFrontier(...values: Parameters<typeof runtime.discardFrontier>) {
          events.log.push("style:discard");
          return runtime.discardFrontier(...values);
        },
      };
    },
  };
});

vi.mock("../../project-service/src/project-delivery-materializer.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../project-service/src/project-delivery-materializer.js")
    >();
  return {
    ...actual,
    createFinalProjectPublicationBuilderV2(
      ...args: Parameters<typeof actual.createFinalProjectPublicationBuilderV2>
    ) {
      const builder = actual.createFinalProjectPublicationBuilderV2(...args);
      return {
        ...builder,
        async build(...values: Parameters<typeof builder.build>) {
          events.log.push("delivery:build");
          return builder.build(...values);
        },
      };
    },
  };
});

const E = new NodeTextEncoder();
const roots: string[] = [];
const owners: ReturnType<typeof createInstalledCheckerSelectionOwnerV1>[] = [];
let installedRoot = "";
let dependencies: Awaited<ReturnType<typeof installTestDependencies>>;

const isEmission = (event: string) =>
  event.startsWith("client-emit:") ||
  event === "publish" ||
  event === "ecosystem" ||
  event === "server-artifact";

beforeAll(async () => {
  installedRoot = mkdtempSync(join(tmpdir(), "karst-typecheck-order-checker-"));
  roots.push(installedRoot);
  await installTestReleasePackages(installedRoot);
  dependencies = await installTestDependencies(installedRoot);
}, 120_000);

afterAll(async () => {
  await Promise.all(owners.splice(0).map((owner) => owner.close()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** `interpreted`: the client runs interpreted (`defaultExecutor.client`). */
function baseContext(interpreted = false) {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    n: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(`${kind}:${n}`) }],
    });
  const base = resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
  if (!interpreted) return base;
  const { id: _id, ...unresolved } = base;
  return resolvedDerivationContextV1({
    ...unresolved,
    admissionConfiguration: {
      ...unresolved.admissionConfiguration,
      defaultExecutor: { client: "interpreter", server: "esm" },
    },
  });
}

function selectionOwner() {
  const owner = createInstalledCheckerSelectionOwnerV1(
    dependencies,
    Object.freeze({
      topicNames: Object.freeze([]),
    }),
    { checker: "tsrs" },
  );
  owners.push(owner);
  return owner;
}

/** The session selector, with every checker verdict and settlement recorded in order. */
function observedSelector(
  owner: ReturnType<typeof selectionOwner>,
): ProjectInstalledCheckerBackendSelectorV1 {
  return Object.freeze({
    async select(...args: Parameters<ProjectInstalledCheckerBackendSelectorV1["select"]>) {
      const selected = await owner.backendSelector.select(...args);
      return Object.freeze({
        ...selected,
        factory: Object.freeze({
          ...selected.factory,
          async create() {
            const attempt = await selected.factory.create();
            if (attempt.kind !== "ready") return attempt;
            const backend = attempt.backend;
            events.closeChecker = () => backend.close();
            return Object.freeze({
              ...attempt,
              backend: Object.freeze({
                authorityId: backend.authorityId,
                async open(...args: Parameters<typeof backend.open>) {
                  events.log.push("check");
                  const result = await backend.open(...args);
                  events.log.push("verdict");
                  return result;
                },
                adopt(...args: Parameters<typeof backend.adopt>) {
                  events.log.push("adopt");
                  return backend.adopt(...args);
                },
                async prepare(...args: Parameters<typeof backend.prepare>) {
                  events.log.push("check");
                  // Make the injected cancellation win before the checker responds. The checker's
                  // own signal never aborts (a request in flight would close the backend), so its
                  // reply waits on the preparation's. It is sent first: an early check is sent
                  // before owner preparation, so emission, where the cancellation fires, follows it.
                  const fault = events.fault;
                  const result = await backend.prepare(...args);
                  if (fault?.kind === "abort" && !fault.controller.signal.aborted) {
                    const cancelled = fault.controller.signal;
                    await new Promise<void>((resolve) => {
                      cancelled.addEventListener("abort", () => resolve(), { once: true });
                    });
                  }
                  events.log.push("verdict");
                  return result;
                },
                settle(...args: Parameters<typeof backend.settle>) {
                  events.log.push(`settle:${args[1]}`);
                  return backend.settle(...args);
                },
                close: () => backend.close(),
                get closed() {
                  return backend.closed;
                },
              }),
            });
          },
        }),
      });
    },
  });
}

/** Material-backed bundler whose graph identity is the selection owner's for each roster. */
async function ecosystemBuilder(root: string): Promise<EcosystemBundleBuilder> {
  const store = createFsEcosystemMaterialStore(join(root, "ecosystem"));
  const base = await clientEcosystemBuilderFixture();
  const candidates = new Map<string, EcosystemCandidateIdentityV1>();
  const key = (options: Parameters<EcosystemBundleBuilder>[0], moduleHash: string) =>
    JSON.stringify([options.libraryHash, moduleHash, [...options.specifiers].sort()]);
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      events.log.push("ecosystem");
      const module = await base(options);
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      const material = await store.putCandidate({
        installedGraphIdentity: ecosystemGraphIdentity(
          dependencies.identity,
          sortedRequestedSpecifiers,
        ),
        sortedRequestedSpecifiers,
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        module,
      });
      candidates.set(key(options, module.hash), ecosystemCandidateIdentityOf(material));
      return module;
    },
    {
      library: base.library,
      installedGraphIdentity: ecosystemGraphIdentity(dependencies.identity, []),
      candidateFor: (
        options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(key(options, module.hash)),
    },
  );
}

interface Harness {
  readonly history: NativeAcceptedProjectHistory;
  readonly host: ReturnType<typeof createProjectAuthoringHostV2>;
  readonly owner: ReturnType<typeof selectionOwner>;
  /** The selected context: every request of this harness names it. */
  readonly context: ReturnType<typeof baseContext>;
  /** The unselected context every selection starts from. */
  readonly base: ReturnType<typeof baseContext>;
}

async function harness(
  root = mkdtempSync(join(tmpdir(), "karst-typecheck-order-")),
  reopen = false,
  autoRepair = false,
  base = baseContext(),
) {
  if (!roots.includes(root)) roots.push(root);
  const history = reopen
    ? openFileAcceptedProjectHistory(root).history
    : createFileAcceptedProjectHistory(root, {
        sessionId: "typecheck-order",
        walEpoch: "typecheck-order-epoch",
        mode: "serving",
      }).history;
  const owner = selectionOwner();
  const builder = await ecosystemBuilder(root);
  const catalog = SolidCatalogSurface.open();
  const host = createProjectAuthoringHostV2({
    session: createProjectAuthoringSessionFifo(),
    history,
    authorities: {
      tenantId: "typecheck-order",
      clientEcosystemBuilder: builder,
      solidCatalog: catalog,
      createCheckerBackend: observedSelector(owner),
    },
    producers: {
      projectId: "typecheck-order",
      activationId: hashCanonicalId("b3:", E.encode("typecheck-order-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "app/main.tsx",
      clientPorts: {
        publish: async (
          modules: readonly { readonly hash: string; readonly bytes: Uint8Array }[],
        ) => {
          events.log.push("publish");
          events.published.push(...modules.map((module) => new TextDecoder().decode(module.bytes)));
          return {
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((m) => m.hash).join("\0"))),
            ),
          };
        },
      },
    },
    style: {
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    },
    policy: {
      revision: 1,
      gateRuleEpoch: "typecheck-order/1",
      policyContextId: hashCanonicalId("b3:", E.encode("typecheck-order-policy")),
      evaluate: () => ({ outcome: "allow" }),
    },
    autoRepair,
    delivery: {
      workspacePrecondition: () => ({ kind: "absent" }),
      publication: createFinalProjectPublicationBuilderV2({
        authorities: async () =>
          ({
            styleAuthority: productionStyleEngineAuthority(
              styleCompileNativeAuthority(),
              CATALOG_CANDIDATE_STYLE_CONTRACT,
            ),
            finalStyle: {
              native: styleCompileNativeAuthority(),
              admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
              catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
            },
          }) as never,
        installedRuntimeAuthority: TEST_INSTALLED_RUNTIME_AUTHORITY,
      }),
    },
  });
  return Object.freeze({
    history,
    host,
    owner,
    context: owner.select(base).context,
    base,
  }) satisfies Harness;
}

const MAIN = [
  'import { createSignal } from "solid-js";',
  'import "./styles.css";',
  'import { total } from "./total";',
  'export async function q(): Promise<number> { "use server"; return 1; }',
  'export function App(){ const [n, setN] = createSignal(1); return <main class="p-4" onClick={() => setN(n() + 1)}>{n() + total}</main>; }',
  "",
].join("\n");
const VALID_TOTAL = "export const total = 1;\n";
// A checker-only refusal: an unbound free read would refuse at normalization, before the check.
const TYPE_ERROR =
  "const values = { present: 1 };\nexport const total = values.missingValue + 1;\n";

function project(total: string, main = MAIN) {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({ path: "app/main.tsx", kind: "module" as const, bytes: E.encode(main) }),
      Object.freeze({
        path: "app/styles.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".p-4 { padding: 1rem; }\n"),
      }),
      Object.freeze({ path: "app/total.ts", kind: "module" as const, bytes: E.encode(total) }),
    ]),
  });
}

/** Exact accepted source text; replacements are expressed against canonical accepted bytes. */
async function acceptedText(h: Harness, path: string): Promise<string> {
  const snapshot = h.host.acceptedSnapshot();
  if (snapshot === null) throw new Error("accepted snapshot required");
  const read = await h.history.readSourcePaths(snapshot.accepted, [path]);
  if (read.kind !== "loaded" || read.files.length !== 1) throw new Error(JSON.stringify(read));
  return new TextDecoder().decode(read.files[0]!.bytes);
}

/** Replace one exact accepted fragment; a fragment the canonical text lacks fails loudly. */
const replacing = (from: string, to: string) => (accepted: string) => {
  if (!accepted.includes(from))
    throw new Error(`accepted source lacks ${JSON.stringify(from)}: ${accepted}`);
  return accepted.replace(from, to);
};

type Change =
  | {
      readonly operation: "replace-source-unit";
      readonly path: string;
      readonly after: string | ((accepted: string) => string);
    }
  | { readonly operation: "create-source-unit"; readonly path: string; readonly after: string };

async function change(h: Harness, changes: readonly Change[], derivationContext = h.context) {
  const basis = h.host.acceptedSnapshot();
  if (basis === null) throw new Error("accepted snapshot required");
  return Object.freeze({
    kind: "project-source" as const,
    change: Object.freeze({
      kind: "source-change" as const,
      version: 1 as const,
      basis,
      changes: Object.freeze(
        await Promise.all(
          changes.map(async (row): Promise<SourceUnitChangeV1> => {
            if (row.operation === "create-source-unit") {
              return Object.freeze({
                operation: "create-source-unit" as const,
                path: row.path,
                source: E.encode(row.after),
              });
            }
            const before = await acceptedText(h, row.path);
            return Object.freeze({
              operation: "replace-source-unit" as const,
              path: row.path,
              expectedContentHash: await sourceContentHash(E.encode(before)),
              source: E.encode(typeof row.after === "string" ? row.after : row.after(before)),
            });
          }),
        ),
      ) as unknown as readonly [SourceUnitChangeV1, ...SourceUnitChangeV1[]],
    }),
    derivationContext,
  });
}

function opening(h: Harness, total: string, main = MAIN) {
  return Object.freeze({
    kind: "project-opening" as const,
    source: project(total, main),
    assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
    derivationContext: h.context,
  });
}

async function accept(
  h: Harness,
  assessment: Awaited<ReturnType<Harness["host"]["authoring"]["assess"]>>,
) {
  const candidate = ready(assessment).candidate;
  const committed = await h.host.authoring.commit(
    candidate,
    undefined,
    new AbortController().signal,
    "agent",
  );
  if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
  return committed.accepted;
}

/** Narrow to a ready candidate, reporting any other outcome's diagnostics. */
function ready(assessment: Awaited<ReturnType<Harness["host"]["authoring"]["assess"]>>) {
  if (assessment.kind !== "ready") {
    throw new Error(
      `${assessment.kind}: ${JSON.stringify("diagnostics" in assessment ? assessment.diagnostics : null)}`,
    );
  }
  return assessment;
}

/** Checker, compiler-local generation and delivery boundaries since `mark`. */
function since(mark: number) {
  const slice = events.log.slice(mark);
  return Object.freeze({
    events: slice,
    checks: slice.filter((event) => event === "check").length,
    emissions: slice.filter(isEmission),
    verdicts: slice.filter((event) => event === "verdict").length,
  });
}

function expectNoPublication(
  assessment: Awaited<ReturnType<Harness["host"]["authoring"]["assess"]>>,
  observed: ReturnType<typeof since>,
) {
  expect(assessment).not.toHaveProperty("candidate");
  expect(observed.events).not.toContain("delivery:build");
  expect(observed.events).not.toContain("settle:accepted");
  expect(assessment.work.deliveryPublication).toEqual([]);
  // A style may refuse before it creates a frontier. Any completed generation
  // with a staged stylesheet must discard that frontier before returning.
  if (observed.emissions.length > 0 && (assessment.work.preparation[0]?.tailwindBuilds ?? 0) > 0) {
    expect(observed.events).toContain("style:discard");
  }
}

it("refuses an opening and a warm edit without publishing their speculative artifacts", async () => {
  const h = await harness();
  let mark = events.log.length;
  const refusedOpening = await h.host.authoring.assess(
    opening(h, TYPE_ERROR),
    new AbortController().signal,
  );
  expect(refusedOpening).toMatchObject({
    kind: "refused",
    diagnostics: [
      expect.objectContaining({ fault: "user", message: expect.stringMatching(/missingValue/u) }),
    ],
  });
  expectNoPublication(refusedOpening, since(mark));
  expect(since(mark).events).toContain("style:discard");
  expect(since(mark).checks).toBe(1);
  expect(refusedOpening.work.preparation[0]?.installedChecker?.checks).toHaveLength(1);
  expect(h.history.accepted()).toBeNull();

  mark = events.log.length;
  const accepted = await accept(
    h,
    await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
  );
  const openingEvents = since(mark);
  expect(openingEvents.checks).toBe(1);
  expect(openingEvents.verdicts).toBe(1);
  expect(openingEvents.emissions).toEqual(
    expect.arrayContaining(["client-emit:image", "publish", "server-artifact"]),
  );
  expect(openingEvents.events.at(-1)).toBe("settle:accepted");

  mark = events.log.length;
  const refusedEdit = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/total.ts",
        after: TYPE_ERROR,
      },
    ]),
    new AbortController().signal,
  );
  expect(refusedEdit).toMatchObject({
    kind: "refused",
    diagnostics: [
      expect.objectContaining({ fault: "user", message: expect.stringMatching(/missingValue/u) }),
    ],
  });
  expectNoPublication(refusedEdit, since(mark));
  expect(since(mark).events).toContain("style:discard");
  expect(since(mark).checks).toBe(1);
  expect(h.history.accepted()).toEqual(accepted);

  // The repair spans two files; its one verdict and its generation name the same candidate.
  mark = events.log.length;
  const publishedBefore = events.published.length;
  const repaired = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "create-source-unit",
        path: "app/missing.ts",
        after: 'export const missingValue = "repaired-marker".length;\n',
      },
      {
        operation: "replace-source-unit",
        path: "app/total.ts",
        after:
          'import { missingValue } from "./missing";\nexport const total = missingValue + 1;\n',
      },
    ]),
    new AbortController().signal,
  );
  const repairedEvents = since(mark);
  ready(repaired);
  expect(repairedEvents.checks).toBe(1);
  expect(repairedEvents.verdicts).toBe(1);
  expect(repaired.work.preparation[0]?.installedChecker?.checks).toHaveLength(1);
  // With UI artifacts off, the edit is addressed: each touched module is emitted as its own owner.
  expect(repairedEvents.emissions).toEqual(
    expect.arrayContaining(["client-emit:app/missing.ts", "client-emit:app/total.ts"]),
  );
  expect(
    events.published.slice(publishedBefore).some((text) => text.includes("repaired-marker")),
  ).toBe(true);
  await accept(h, repaired);
  expect(since(mark).events.at(-1)).toBe("settle:accepted");
}, 180_000);

it("settles failure, cancellation and non-commit without changing accepted history", async () => {
  const h = await harness();
  const accepted = await accept(
    h,
    await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
  );
  const edit = (after: string) =>
    change(h, [
      {
        operation: "replace-source-unit",
        path: "app/total.ts",
        after,
      },
    ]);

  // Emission throws: held, the successful candidate is abandoned and style discarded.
  events.fault = { kind: "throw" };
  let mark = events.log.length;
  const thrown = await h.host.authoring.assess(
    await edit("export const total = 2;\n"),
    new AbortController().signal,
  );
  expect(thrown.kind).toBe("held");
  expect(since(mark).checks).toBe(1);
  expect(since(mark).verdicts).toBe(1);
  // The addressed path builds the server artifact first; the injected fault fires at the
  // first client emission and stops generation there.
  const faultedEmissions = since(mark).emissions;
  expect(faultedEmissions.filter((event) => event.startsWith("client-emit:"))).toHaveLength(1);
  expect(faultedEmissions.at(-1)).toMatch(/^client-emit:/u);
  expect(since(mark).events).toContain("settle:abandoned");
  expect(since(mark).events).not.toContain("settle:accepted");
  expect(h.history.accepted()).toEqual(accepted);

  // Cancellation can now win while the checker is still running.
  const controller = new AbortController();
  events.fault = { kind: "abort", controller };
  mark = events.log.length;
  const cancelled = await h.host.authoring.assess(
    await edit("export const total = 3;\n"),
    controller.signal,
  );
  expect(cancelled.kind).toBe("cancelled");
  expect(since(mark).events).not.toContain("settle:accepted");
  expectNoPublication(cancelled, since(mark));
  expect(h.history.accepted()).toEqual(accepted);

  // A failed speculative emission must not hide the checker's recovery request.
  await events.closeChecker?.();
  events.fault = { kind: "throw" };
  mark = events.log.length;
  const failedSpeculation = await h.host.authoring.assess(
    await edit("export const total = 4;\n"),
    new AbortController().signal,
  );
  expect(failedSpeculation).toMatchObject({
    kind: "cold-required",
    reason: "installed-checker-state-missing",
  });
  expect(since(mark).emissions.some((event) => event.startsWith("client-emit:"))).toBe(true);
  expectNoPublication(failedSpeculation, since(mark));
  const snapshot = h.host.acceptedSnapshot();
  if (snapshot === null) throw new Error("accepted snapshot required");
  const recovered = await h.host.recovery.recoverAccepted(
    {
      snapshot,
      derivationContext: h.context,
      reason: "installed-checker-state-missing",
    },
    new AbortController().signal,
  );
  expect(recovered.outcome.kind).toBe("recovered");
  expect(h.history.accepted()).toEqual(accepted);

  // A ready candidate that is never committed settles as abandoned.
  mark = events.log.length;
  const uncommitted = await h.host.authoring.assess(
    await edit("export const total = 4;\n"),
    new AbortController().signal,
  );
  if (uncommitted.kind !== "ready") throw new Error(JSON.stringify(uncommitted));
  await abandonProjectAuthoringAttemptV1(h.host.authoring, uncommitted.candidate);
  expect(since(mark).events.at(-1)).toBe("settle:abandoned");
  expect(h.history.accepted()).toEqual(accepted);

  // The next valid edit checks from the retained accepted proof and lands.
  mark = events.log.length;
  const next = await h.host.authoring.assess(
    await edit("export const total = 5;\n"),
    new AbortController().signal,
  );
  ready(next);
  expect(since(mark).checks).toBe(1);
  expect(since(mark).verdicts).toBe(1);
  const landed = await accept(h, next);
  expect(landed.head.seq).toBe(accepted.head.seq + 1);
}, 180_000);

it("takes a confirmation on an allowed assessment only when it carries row rules, and records them", async () => {
  const h = await harness();
  const accepted = await accept(
    h,
    await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
  );
  const assess = async () =>
    ready(
      await h.host.authoring.assess(
        await change(h, [
          {
            operation: "replace-source-unit",
            path: "app/total.ts",
            after: "export const total = 6;\n",
          },
        ]),
        new AbortController().signal,
      ),
    ).candidate;
  const rowRules = [
    { misfit: "enum/todo/status/archived", action: "map-value" as const, to: "done" },
  ];

  const plain = await assess();
  expect(plain.gate.kind).toBe("allow");
  expect(
    await h.host.authoring.commit(
      plain,
      {
        assessmentId: plain.gate.assessment.assessmentId,
        confirmationId: "restore-confirmation-v1:plain",
      },
      new AbortController().signal,
      "agent",
    ),
  ).toMatchObject({ kind: "refused", reason: "confirmation-mismatch" });
  expect(h.history.accepted()).toEqual(accepted);

  const ruled = await assess();
  const committed = await h.host.authoring.commit(
    ruled,
    {
      assessmentId: ruled.gate.assessment.assessmentId,
      confirmationId: "restore-confirmation-v1:ruled",
      rowRules,
    },
    new AbortController().signal,
    "agent",
  );
  if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
  expect(committed.accepted.admission).toMatchObject({
    confirmationId: "restore-confirmation-v1:ruled",
    rowRules,
  });
}, 180_000);

it("checks a server edit before publication and stores a className alias as authored", async () => {
  const h = await harness();
  await accept(
    h,
    await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
  );

  let mark = events.log.length;
  const refused = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/main.tsx",
        after: replacing("return 1;", "return ({ present: 1 }).missingValue;"),
      },
    ]),
    new AbortController().signal,
  );
  expect(refused).toMatchObject({
    kind: "refused",
    diagnostics: [
      expect.objectContaining({ fault: "user", message: expect.stringMatching(/missingValue/u) }),
    ],
  });
  expect(since(mark).checks).toBe(1);
  expectNoPublication(refused, since(mark));

  mark = events.log.length;
  const server = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/main.tsx",
        after: replacing("return 1;", "return 2;"),
      },
    ]),
    new AbortController().signal,
  );
  const serverEvents = since(mark);
  ready(server);
  expect(serverEvents.checks).toBe(1);
  expect(serverEvents.verdicts).toBe(1);
  expect(serverEvents.emissions).toContain("server-artifact");
  await accept(h, server);

  // Default authoring settings: the alias is not rewritten. The installed checker typechecks the
  // stored `className` bytes, and accepted source keeps them exactly.
  const beforeAlias = await acceptedText(h, "app/main.tsx");
  const aliasText = replacing('class="p-4"', 'className="p-4"')(beforeAlias);
  mark = events.log.length;
  const alias = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/main.tsx",
        after: aliasText,
      },
    ]),
    new AbortController().signal,
  );
  const aliasEvents = since(mark);
  ready(alias);
  expect(aliasEvents.checks).toBe(1);
  expect(aliasEvents.verdicts).toBe(1);
  await accept(h, alias);
  expect(await acceptedText(h, "app/main.tsx")).toBe(aliasText);

  // `class` beside `className` still collides after alias resolution.
  const duplicate = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/main.tsx",
        after: replacing('className="p-4"', 'className="p-4" class="p-2"'),
      },
    ]),
    new AbortController().signal,
  );
  expect(duplicate).toMatchObject({
    kind: "refused",
    diagnostics: [
      expect.objectContaining({ fault: "user", message: expect.stringMatching(/duplicate/iu) }),
    ],
  });
}, 180_000);

it("with auto-repair on, a className-only edit is a normalized no-op", async () => {
  const h = await harness(undefined, false, true);
  await accept(
    h,
    await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
  );
  const mark = events.log.length;
  const unchanged = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/main.tsx",
        after: replacing('class="p-4"', 'className="p-4"'),
      },
    ]),
    new AbortController().signal,
  );
  expect(unchanged.kind).toBe("unchanged");
  expect(since(mark).events).toEqual([]);
}, 180_000);

it("recovers accepted facts without opening the checker, then the first edit adopts it and admits a checked successor", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-typecheck-order-recovery-"));
  const first = await harness(root);
  await accept(
    first,
    await first.host.authoring.assess(opening(first, VALID_TOTAL), new AbortController().signal),
  );
  await first.history.close();

  const h = await harness(root, true);
  expect(await h.history.recover()).toMatchObject({ kind: "recovered" });
  const snapshot = h.host.acceptedSnapshot();
  if (snapshot === null) throw new Error("reopened snapshot unavailable");
  let mark = events.log.length;
  const recovery = await h.host.recovery.recoverAccepted(
    {
      snapshot,
      derivationContext: h.context,
      reason: "accepted-facts-missing",
    },
    new AbortController().signal,
  );
  if (recovery.outcome.kind !== "recovered") throw new Error(JSON.stringify(recovery.outcome));
  const recoveryEvents = since(mark);
  expect(recoveryEvents.checks).toBe(0);
  expect(recoveryEvents.verdicts).toBe(0);
  expect(recoveryEvents.emissions).toEqual(
    expect.arrayContaining(["client-emit:image", "publish"]),
  );

  mark = events.log.length;
  const successor = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/total.ts",
        after: "export const total = 2;\n",
      },
    ]),
    new AbortController().signal,
  );
  ready(successor);
  // The recovered revision is adopted unchecked; the edit's own successor check is the one check.
  const edited = since(mark).events.filter((event) => event === "adopt" || event === "check");
  expect(edited).toEqual(["adopt", "check"]);
  expect(since(mark).verdicts).toBe(1);
  await accept(h, successor);
  await h.history.close();
}, 180_000);

/**
 * Warm = cold for the accepted head: a forced recovery re-derives its facts and artifacts cold and
 * checks them against the accepted record (KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH), and a project opening of the same source on a
 * fresh checker backend admits it under the same context, roster and artifact ids.
 */
async function expectWarmEqualsCold(h: Harness, accepted: AcceptedProjectRevisionV3) {
  const snapshot = h.host.acceptedSnapshot();
  if (snapshot === null) throw new Error("accepted snapshot required");
  const recovered = await h.host.recovery.recoverAccepted(
    { snapshot, derivationContext: h.context, reason: "accepted-facts-missing" },
    new AbortController().signal,
  );
  expect(recovered.outcome.kind).toBe("recovered");
  const loaded = await h.history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const fresh = await harness(undefined, false, false, h.base);
  const cold = ready(
    await fresh.host.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: loaded.material.source,
        assets: loaded.material.assets,
        derivationContext: fresh.context,
      }),
      new AbortController().signal,
    ),
  );
  expect(cold.candidate.prepared.derivationContextId).toBe(
    accepted.derivationAuthority.derivationContextId,
  );
  const coldAccepted = await accept(fresh, cold);
  expect(coldAccepted.ecosystem?.sortedRequestedSpecifiers ?? []).toEqual(
    accepted.ecosystem?.sortedRequestedSpecifiers ?? [],
  );
  expect(coldAccepted.clientArtifactAuthorityId).toBe(accepted.clientArtifactAuthorityId);
  expect(coldAccepted.serverArtifactAuthorityId).toBe(accepted.serverArtifactAuthorityId);
}

// `const X: Component<P> = (props) => …` carries its props contract on the declarator: the checker
// reads the authored source, so a use passing a wrong prop type refuses KST_TYPE_ERROR at the use.
it("refuses a use of a declarator-typed component that passes a wrong prop type, at the use", async () => {
  const main = replacing(
    'import { createSignal } from "solid-js";',
    'import { createSignal, type Component } from "solid-js";\nconst Badge: Component<{ n: number }> = (props) => <b>{props.n}</b>;',
  )(replacing("{n() + total}", '{n() + total}<Badge n="three" />')(MAIN));
  const h = await harness();
  const refused = await h.host.authoring.assess(
    opening(h, VALID_TOTAL, main),
    new AbortController().signal,
  );
  expect(refused).toMatchObject({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_TYPE_ERROR",
        repair: {
          params: {
            tsCode: 2322,
            candidateFile: "app/main.tsx",
            candidateStart: main.indexOf('n="three"'),
          },
        },
      },
    ],
  });
  // The same component used with its declared prop type is accepted.
  await accept(
    h,
    await h.host.authoring.assess(
      opening(h, VALID_TOTAL, main.replace('n="three"', "n={3}")),
      new AbortController().signal,
    ),
  );
}, 180_000);

// An enum's name is a type as well as a value: an edit to an exported enum, or to a private one an
// exported signature names, rechecks its importers, warm as cold.
it("rechecks an importer when an enum it reads, or a private enum an import's signature names, changes", async () => {
  const total = [
    "enum Unit { One = 1, Two = 2 }",
    "export enum Size { S = 1, L = 2 }",
    "export function unit(): Unit { return Unit.Two; }",
    "export const total = Size.L;",
    "",
  ].join("\n");
  const main = replacing(
    "{n() + total}",
    "{n() + total + unit() * 2 + Size.S}",
  )(
    replacing(
      'import { total } from "./total";',
      'import { Size, total, unit } from "./total";',
    )(MAIN),
  );
  const h = await harness();
  await accept(
    h,
    await h.host.authoring.assess(opening(h, total, main), new AbortController().signal),
  );
  const edit = async (from: string, to: string) =>
    h.host.authoring.assess(
      await change(h, [
        { operation: "replace-source-unit", path: "app/total.ts", after: replacing(from, to) },
      ]),
      new AbortController().signal,
    );
  // A member value changes: the importer still checks, and the accepted head derives cold alike.
  await expectWarmEqualsCold(h, await accept(h, await edit("L = 2", "L = 3")));
  const edited = total.replace("L = 2", "L = 3");
  /** A warm refusal of `from` -> `to` equals a cold opening's of the edited source. */
  const refusesWarmAsCold = async (from: string, to: string, message: RegExp) => {
    const warm = await edit(from, to);
    expect(warm).toMatchObject({
      kind: "refused",
      diagnostics: [expect.objectContaining({ message: expect.stringMatching(message) })],
    });
    const fresh = await harness(undefined, false, false, h.base);
    const cold = await fresh.host.authoring.assess(
      opening(fresh, edited.replace(from, to), main),
      new AbortController().signal,
    );
    expect(cold.kind).toBe("refused");
    expect("diagnostics" in cold ? cold.diagnostics : undefined).toEqual(
      "diagnostics" in warm ? warm.diagnostics : undefined,
    );
  };
  // The importer reads a removed member.
  await refusesWarmAsCold("S = 1, ", "", /Property 'S' does not exist/u);
  // `unit(): Unit` is unchanged text; the private enum it names becomes a string enum.
  await refusesWarmAsCold("One = 1, Two = 2", 'One = "one", Two = "two"', /arithmetic operation/u);
}, 180_000);

// `declare global` reaches modules that do not import its file, so an edit to a module holding one
// checks the project completely: the reader that does not import it refuses, warm as cold.
it("rechecks a module reading a global that another module's declare global block declares", async () => {
  const globals = (type: string) =>
    `declare global {\n  interface Window { karstDepth: ${type} }\n}\nexport const marker = 1;\n`;
  const main = replacing(
    "{n() + total}",
    "{n() + total + depth}",
  )(
    replacing(
      "const [n, setN] = createSignal(1);",
      "const [n, setN] = createSignal(1); const depth: number = window.karstDepth;",
    )(MAIN),
  );
  const source = (type: string) =>
    Object.freeze({
      revision: 1 as const,
      files: Object.freeze(
        [
          ...project(VALID_TOTAL, main).files,
          Object.freeze({
            path: "app/globals.ts",
            kind: "module" as const,
            bytes: E.encode(globals(type)),
          }),
        ].sort((left, right) => (left.path < right.path ? -1 : 1)),
      ),
    });
  const openingOf = (h: Harness, type: string) =>
    Object.freeze({
      kind: "project-opening" as const,
      source: source(type),
      assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
      derivationContext: h.context,
    });
  const h = await harness();
  await accept(
    h,
    await h.host.authoring.assess(openingOf(h, "number"), new AbortController().signal),
  );
  const edit = async (type: string) =>
    h.host.authoring.assess(
      await change(h, [
        {
          operation: "replace-source-unit",
          path: "app/globals.ts",
          after: replacing("karstDepth: number", `karstDepth: ${type}`),
        },
      ]),
      new AbortController().signal,
    );
  const warm = await edit("string");
  expect(warm).toMatchObject({
    kind: "refused",
    diagnostics: [
      expect.objectContaining({
        code: "KST_TYPE_ERROR",
        repair: expect.objectContaining({
          params: expect.objectContaining({ candidateFile: "app/main.tsx" }),
        }),
      }),
    ],
  });
  const fresh = await harness(undefined, false, false, h.base);
  const cold = await fresh.host.authoring.assess(
    openingOf(fresh, "string"),
    new AbortController().signal,
  );
  expect("diagnostics" in cold ? cold.diagnostics : undefined).toEqual(
    "diagnostics" in warm ? warm.diagnostics : undefined,
  );
  // A compatible change is accepted, and the accepted head derives cold alike.
  await expectWarmEqualsCold(h, await accept(h, await edit("1 | 2")));
}, 180_000);

// T1-T2 (roster-free context): the client library roster is not part of the derivation context, so
// a first library import and the removal of its last import keep the context and check on the live
// backend: one preparation, no checker startup.
it("keeps the derivation context and the live checker when a client library import is added, made type-only and back, left unread and read again, and removed", async () => {
  const h = await harness();
  await accept(
    h,
    await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
  );
  const valueSource = (library: boolean) =>
    library
      ? 'import { Button } from "@kobalte/core/button";\nexport function Value(){ Button; return <span>1</span>; }\n'
      : "export function Value(){ return <span>1</span>; }\n";
  const withValue = (accepted: string) =>
    replacing(
      "{n() + total}",
      "{n() + total}<Value />",
    )(
      replacing(
        'import { total } from "./total";',
        'import { total } from "./total";\nimport { Value } from "./value";',
      )(accepted),
    );
  const contextId = h.history.accepted()!.derivationAuthority.derivationContextId;
  const step = async (changes: readonly Change[], library: boolean, addressed = false) => {
    const mark = events.log.length;
    const request = await change(h, changes);
    expect(request.derivationContext.id).toBe(contextId);
    const assessment = ready(await h.host.authoring.assess(request, new AbortController().signal));
    const observed = since(mark);
    expect(assessment.candidate.prepared.derivationContextId).toBe(contextId);
    expect(assessment.work.preparation[0]?.installedChecker).toMatchObject({
      startups: [],
      checks: [expect.any(Object)],
    });
    expect(observed.checks).toBe(1);
    expect(observed.verdicts).toBe(1);
    expect(assessment.work.preparation).toHaveLength(1);
    expect(
      assessment.candidate.prepared.ecosystem?.sortedRequestedSpecifiers.includes(
        "@kobalte/core/button",
      ) ?? false,
    ).toBe(library);
    if (addressed) {
      // Only the edited module's partition emits; the complete pass emits the image.
      expect(observed.emissions).toContain("client-emit:app/value.tsx");
      expect(observed.emissions).not.toContain("client-emit:image");
    }
    const accepted = await accept(h, assessment);
    await expectWarmEqualsCold(h, accepted);
    return assessment.work.preparation[0]!.installedChecker!.checks[0]!.diagnosticQueriesStarted;
  };
  // T1: a first client library import.
  await step(
    [
      { operation: "create-source-unit", path: "app/value.tsx", after: valueSource(true) },
      { operation: "replace-source-unit", path: "app/main.tsx", after: withValue },
    ],
    true,
  );
  // `import` to `import type` and back keeps the import's resolution row; only the value import
  // puts the library in the roster, warm as cold, so the type-only edit takes the complete pass.
  const typeOnly = (accepted: string) =>
    replacing(
      "Button;",
      "const b: typeof Button | undefined = undefined; b;",
    )(replacing("import {", "import type {")(accepted));
  await step([{ operation: "replace-source-unit", path: "app/value.tsx", after: typeOnly }], false);
  await step(
    [{ operation: "replace-source-unit", path: "app/value.tsx", after: valueSource(true) }],
    true,
  );
  // The last read of the library's binding removed and restored: the unread binding settles to
  // `import { type Button }`, but the roster follows the statement's form, so it keeps the library
  // and both edits stay addressed, warm as cold.
  await step(
    [
      {
        operation: "replace-source-unit",
        path: "app/value.tsx",
        after: replacing(" Button;", ""),
      },
    ],
    true,
    true,
  );
  await step(
    [{ operation: "replace-source-unit", path: "app/value.tsx", after: valueSource(true) }],
    true,
    true,
  );
  // T2: the removal of the library's last import.
  await step(
    [{ operation: "replace-source-unit", path: "app/value.tsx", after: valueSource(false) }],
    false,
  );
  // T3 asks for a roster change with no source change at the importing module. No edit makes one:
  // a module's client partition and its library specifiers are derived from its own file
  // (`clientClaimPartitionInputForCurrentFileV1`), and a module no importer reaches still compiles
  // as a client partition. Dropping the last importer of `app/value.tsx` keeps its library in the
  // roster, warm and cold alike.
  await step(
    [{ operation: "replace-source-unit", path: "app/value.tsx", after: valueSource(true) }],
    true,
  );
  await step(
    [
      {
        operation: "replace-source-unit",
        path: "app/main.tsx",
        after: (accepted) =>
          replacing(
            "{n() + total}<Value />",
            "{n() + total}",
          )(replacing('import { Value } from "./value";\n', "")(accepted)),
      },
    ],
    true,
  );
  // An edit that keeps its imports after these is no complete check (three documents).
  expect(
    await step(
      [
        {
          operation: "replace-source-unit",
          path: "app/value.tsx",
          after: (accepted) => replacing("<span>1</span>", "<span>2</span>")(accepted),
        },
      ],
      true,
    ),
  ).toBeLessThan(3);
}, 180_000);

// An edit to a module no server code reads (`app/total.ts` feeds only the client `App`, beside the
// `"use server"` function `q`) keeps the predecessor's server artifact, whose id is then the cold
// derivation of the edited source too.
describe("a client-only module edit keeps warm = cold for the server artifact", () => {
  it.each([
    ["a value", VALID_TOTAL, "export const total = 3;\n"],
    [
      "a top-level side effect",
      "export const total = 1;\nconsole.log('total', 1);\n",
      "export const total = 1;\nconsole.log('total', 3);\n",
    ],
  ])(
    "%s",
    async (_label, before, after) => {
      const h = await harness();
      const opened = await accept(
        h,
        await h.host.authoring.assess(opening(h, before), new AbortController().signal),
      );
      const accepted = await accept(
        h,
        await h.host.authoring.assess(
          await change(h, [{ operation: "replace-source-unit", path: "app/total.ts", after }]),
          new AbortController().signal,
        ),
      );
      // The server artifact's analysis project holds only the modules the server reads.
      expect(accepted.serverArtifactAuthorityId).toBe(opened.serverArtifactAuthorityId);
      await expectWarmEqualsCold(h, accepted);
    },
    180_000,
  );

  const projectOf = (files: Readonly<Record<string, string>>) =>
    Object.freeze({
      revision: 1 as const,
      files: Object.freeze([
        Object.freeze({
          path: "app/styles.css",
          kind: "stylesheet" as const,
          bytes: E.encode(".p-4 { padding: 1rem; }\n"),
        }),
        ...Object.entries(files).map(([path, text]) =>
          Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
        ),
      ]),
    });
  const openingOf = (h: Harness, files: Readonly<Record<string, string>>) =>
    Object.freeze({
      kind: "project-opening" as const,
      source: projectOf(files),
      assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
      derivationContext: h.context,
    });
  /** The diagnostics of a refused assessment; anything else fails. */
  const refusal = (assessment: Awaited<ReturnType<Harness["host"]["authoring"]["assess"]>>) => {
    expect(assessment.kind).toBe("refused");
    return "diagnostics" in assessment ? assessment.diagnostics : undefined;
  };
  const SPLIT_MAIN =
    'import "./styles.css";\nimport { total } from "./total";\n' +
    'export function App(){ return <main class="p-4">{total}</main>; }\n';
  const API =
    'import { helper } from "./helper";\n' +
    'export async function q(): Promise<number> { "use server"; return helper(); }\n';
  const HELPER = (n: number) => `export function helper(): number { return ${n}; }\n`;
  /** `run`'s result and the work counts it records. */
  const counting = async <T>(run: () => Promise<T>) => {
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: () => {},
    };
    try {
      return { result: await run(), counts };
    } finally {
      if (previous === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = previous;
    }
  };

  // KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE reads every module of the project: a cold opening refuses a load-time write the server
  // would read in a module it does not load, so a warm edit that makes one refuses too.
  it("refuses a load-time globalThis write in a module the server does not load", async () => {
    const written = "export const total = 1;\n(globalThis as any).__x = 5;\n";
    const fresh = await harness();
    const cold = refusal(
      await fresh.host.authoring.assess(opening(fresh, written), new AbortController().signal),
    );
    expect(cold).toMatchObject([{ code: "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE" }]);
    const h = await harness();
    await accept(
      h,
      await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
    );
    const warm = refusal(
      await h.host.authoring.assess(
        await change(h, [
          { operation: "replace-source-unit", path: "app/total.ts", after: written },
        ]),
        new AbortController().signal,
      ),
    );
    expect(warm).toEqual(cold);
  }, 180_000);

  // A server edit that makes the server load a module (`shared`) whose state an unreached module
  // (`orphan`) writes at load refuses, though the addressed analysis never reads `orphan`.
  it.each([
    ["without operation rows", SPLIT_MAIN],
    [
      "with operation rows",
      'import "./styles.css";\nimport { total } from "./total";\nimport { q } from "./api";\n' +
        'export function App(){ return <main class="p-4" onClick={() => q()}>{total}</main>; }\n',
    ],
  ])(
    "refuses an unreached module's load-time write the server now reads, %s",
    async (_l, main) => {
      const files = {
        "app/main.tsx": main,
        "app/api.ts": API,
        "app/helper.ts": HELPER(1),
        "app/total.ts": VALID_TOTAL,
        "app/shared.ts": "export const shared = { v: 0 };\n",
        "app/orphan.ts": 'import { shared } from "./shared";\nshared.v = 5;\nexport const o = 1;\n',
      };
      const api =
        'import { helper } from "./helper";\nimport { shared } from "./shared";\n' +
        'export async function q(): Promise<number> { "use server"; return helper() + shared.v; }\n';
      const fresh = await harness();
      const cold = refusal(
        await fresh.host.authoring.assess(
          openingOf(fresh, { ...files, "app/api.ts": api }),
          new AbortController().signal,
        ),
      );
      expect(cold).toMatchObject([{ code: "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE" }]);
      const h = await harness();
      await accept(
        h,
        await h.host.authoring.assess(openingOf(h, files), new AbortController().signal),
      );
      const warm = refusal(
        await h.host.authoring.assess(
          await change(h, [{ operation: "replace-source-unit", path: "app/api.ts", after: api }]),
          new AbortController().signal,
        ),
      );
      expect(warm).toEqual(cold);
    },
    180_000,
  );

  // A server edit first stores the server analysis cutoff basis; the client-only edit that then
  // makes a load-time `globalThis` write reuses that analysis (where the edit changes nothing it
  // reads), and still builds and refuses.
  it.each([
    ["a read becomes a write", "(globalThis as any).__x === 5;", "(globalThis as any).__x = 5;", 1],
    [
      "keys become an assign",
      "Object.keys(globalThis);",
      "Object.assign(globalThis, { x: 5 });",
      1,
    ],
    ["a log becomes a write", "console.log(5);", "(globalThis as any).__x = 5;", 0],
    [
      "an addition becomes an update",
      "(globalThis as any).__x + 1;",
      "(globalThis as any).__x++;",
      1,
    ],
  ])(
    "refuses after a cutoff-reused server analysis: %s",
    async (_label, before, after, cutoff) => {
      const main = MAIN.replace("return 1;", "return 2;");
      const written = `export const total = 1;\n${after}\n`;
      const fresh = await harness();
      const cold = refusal(
        await fresh.host.authoring.assess(
          openingOf(fresh, { "app/main.tsx": main, "app/total.ts": written }),
          new AbortController().signal,
        ),
      );
      expect(cold).toMatchObject([{ code: "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE" }]);
      const h = await harness();
      await accept(
        h,
        await h.host.authoring.assess(
          openingOf(h, {
            "app/main.tsx": MAIN,
            "app/total.ts": `export const total = 1;\n${before}\n`,
          }),
          new AbortController().signal,
        ),
      );
      await accept(
        h,
        await h.host.authoring.assess(
          await change(h, [
            { operation: "replace-source-unit", path: "app/main.tsx", after: main },
          ]),
          new AbortController().signal,
        ),
      );
      const edit = await change(h, [
        { operation: "replace-source-unit", path: "app/total.ts", after: written },
      ]);
      const { result, counts } = await counting(() =>
        h.host.authoring.assess(edit, new AbortController().signal),
      );
      expect(counts.get("service.server-analysis.cutoff") ?? 0).toBe(cutoff);
      expect(counts.get("gate.affected.server-owner.built.unloaded-statement")).toBe(1);
      expect(refusal(result)).toEqual(cold);
    },
    180_000,
  );

  // KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE never refuses where a cold build loads no authored module (no server export) or the
  // module is interpreted, so such an edit is accepted warm too and takes no server attempt.
  it("accepts load-time writes in a project with no server export, warm as cold", async () => {
    const h = await harness();
    await accept(
      h,
      await h.host.authoring.assess(
        openingOf(h, {
          "app/main.tsx": SPLIT_MAIN,
          "app/total.ts": VALID_TOTAL,
          "app/zorphan.ts": "export const z = 1;\n(globalThis as any).__z = 1;\n",
        }),
        new AbortController().signal,
      ),
    );
    await accept(
      h,
      await h.host.authoring.assess(
        await change(h, [
          {
            operation: "replace-source-unit",
            path: "app/main.tsx",
            after: replacing('class="p-4"', 'class="p-4" title="x"'),
          },
        ]),
        new AbortController().signal,
      ),
    );
    const mark = events.log.length;
    const accepted = await accept(
      h,
      await h.host.authoring.assess(
        await change(h, [
          {
            operation: "replace-source-unit",
            path: "app/total.ts",
            after: "export const total = 1;\n(globalThis as any).__x = 5;\n",
          },
        ]),
        new AbortController().signal,
      ),
    );
    expect(since(mark).events).not.toContain("server-artifact");
    await expectWarmEqualsCold(h, accepted);
  }, 180_000);

  // The interpreted client's server is still the ESM image, which loads no `app/total.ts`, so the
  // write refuses warm as cold. With a server NF record, the record's statement join decides a
  // module the server interprets: no build refuses it, and the edit takes no server attempt.
  const interpretedContext = (server: "esm" | "interpreter") => {
    const { id: _id, ...unresolved } = baseContext();
    return resolvedDerivationContextV1({
      ...unresolved,
      admissionConfiguration: {
        ...unresolved.admissionConfiguration,
        defaultExecutor: { client: "interpreter", server },
      },
    });
  };
  const WRITTEN_TOTAL = "export const total = 1;\n(globalThis as any).__x = 5;\n";
  it("refuses a load-time write in an interpreted client module the ESM server does not load", async () => {
    const base = interpretedContext("esm");
    const fresh = await harness(undefined, false, false, base);
    const cold = refusal(
      await fresh.host.authoring.assess(
        opening(fresh, WRITTEN_TOTAL),
        new AbortController().signal,
      ),
    );
    expect(cold).toMatchObject([{ code: "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE" }]);
    const h = await harness(undefined, false, false, base);
    await accept(
      h,
      await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
    );
    const warm = refusal(
      await h.host.authoring.assess(
        await change(h, [
          { operation: "replace-source-unit", path: "app/total.ts", after: WRITTEN_TOTAL },
        ]),
        new AbortController().signal,
      ),
    );
    expect(warm).toEqual(cold);
  }, 180_000);

  // The interpreted rule may still take the attempt (here the module gains a server unit); the
  // unloaded-statement criterion does not add one.
  it("accepts a load-time write in a module the server interprets, taking no unloaded-statement attempt", async () => {
    const h = await harness(undefined, false, false, interpretedContext("interpreter"));
    await accept(
      h,
      await h.host.authoring.assess(opening(h, VALID_TOTAL), new AbortController().signal),
    );
    const edit = await change(h, [
      { operation: "replace-source-unit", path: "app/total.ts", after: WRITTEN_TOTAL },
    ]);
    const { result, counts } = await counting(() =>
      h.host.authoring.assess(edit, new AbortController().signal),
    );
    expect(counts.has("gate.affected.server-attempt.unloaded-statement")).toBe(false);
    expect(counts.has("gate.affected.server-attempt.owner-criteria")).toBe(false);
    await expectWarmEqualsCold(h, await accept(h, result));
  }, 180_000);

  // Under a server NF record (`li` runs interpreted), a load-time read of a module the server
  // interprets (`zi`, which no server code imports) refuses warm as cold; one of a module the server neither loads nor interprets
  // (`helper`) refuses nothing, so the edit takes no unloaded-statement attempt.
  it("refuses a load-time read of an interpreted server module, and only that, under a server record", async () => {
    const li =
      '"use interpreter";\nexport async function li(): Promise<number> { "use server"; return 1; }\n';
    const main =
      'import "./styles.css";\nimport { total } from "./total";\nimport { li } from "./li";\n' +
      'export async function q(): Promise<number> { "use server"; return 1; }\n' +
      'export function App(){ return <main class="p-4" onClick={() => li()}>{total}</main>; }\n';
    const files = {
      "app/main.tsx": main,
      "app/li.ts": li,
      "app/total.ts": VALID_TOTAL,
      "app/zi.ts": '"use interpreter";\nexport const z = 1;\n',
    };
    const readsZi = 'import { z } from "./zi";\nexport const total = 1;\nconsole.log(z);\n';
    const fresh = await harness();
    const cold = refusal(
      await fresh.host.authoring.assess(
        openingOf(fresh, { ...files, "app/total.ts": readsZi }),
        new AbortController().signal,
      ),
    );
    expect(cold).toMatchObject([{ code: "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE" }]);
    const h = await harness();
    await accept(
      h,
      await h.host.authoring.assess(openingOf(h, files), new AbortController().signal),
    );
    const warm = refusal(
      await h.host.authoring.assess(
        await change(h, [
          { operation: "replace-source-unit", path: "app/total.ts", after: readsZi },
        ]),
        new AbortController().signal,
      ),
    );
    expect(warm).toEqual(cold);
    const edit = await change(h, [
      {
        operation: "create-source-unit",
        path: "app/helper.ts",
        after: "export const helper = 1;\n",
      },
      {
        operation: "replace-source-unit",
        path: "app/total.ts",
        after:
          'import { helper } from "./helper";\nexport const total = 1;\nconsole.log(helper);\n',
      },
    ]);
    const { result, counts } = await counting(() =>
      h.host.authoring.assess(edit, new AbortController().signal),
    );
    expect(counts.has("gate.affected.server-attempt.unloaded-statement")).toBe(false);
    await expectWarmEqualsCold(h, await accept(h, result));
  }, 180_000);

  // A server function outside the carrier, with no operation rows: a server-side edit analyzes the
  // addressed modules once (not the module no one imports), and a client-only edit keeps the
  // artifact.
  it("analyzes a server edit once over the addressed modules, warm as cold", async () => {
    const h = await harness();
    const opened = await accept(
      h,
      await h.host.authoring.assess(
        openingOf(h, {
          "app/main.tsx": SPLIT_MAIN,
          "app/api.ts": API,
          "app/helper.ts": HELPER(1),
          "app/total.ts": VALID_TOTAL,
          "app/orphan.ts": "export const unused = 1;\n",
        }),
        new AbortController().signal,
      ),
    );
    let mark = events.log.length;
    const helped = await accept(
      h,
      await h.host.authoring.assess(
        await change(h, [
          { operation: "replace-source-unit", path: "app/helper.ts", after: HELPER(2) },
        ]),
        new AbortController().signal,
      ),
    );
    const analyses = since(mark).events.filter((event) => event.startsWith("analysis:"));
    expect(analyses).toHaveLength(1);
    expect(analyses[0]).not.toContain("app/orphan.ts");
    expect(helped.serverArtifactAuthorityId).not.toBe(opened.serverArtifactAuthorityId);
    await expectWarmEqualsCold(h, helped);
    mark = events.log.length;
    const totaled = await accept(
      h,
      await h.host.authoring.assess(
        await change(h, [
          {
            operation: "replace-source-unit",
            path: "app/total.ts",
            after: "export const total = 4;\n",
          },
        ]),
        new AbortController().signal,
      ),
    );
    expect(since(mark).events).not.toContain("server-artifact");
    expect(totaled.serverArtifactAuthorityId).toBe(helped.serverArtifactAuthorityId);
    await expectWarmEqualsCold(h, totaled);
  }, 180_000);

  // `api.ts`'s server function stops reading module state while `w.ts` starts writing
  // `globalThis`. The opening combined the module stores; the edit's analysis reads none, so its
  // output carries none, as a derivation without retention (the cutoff check's) does.
  const READS_W =
    'import { w } from "./w";\n' +
    'export async function s(): Promise<number> { "use server"; return w; }\n';
  const NO_W = 'export async function s(): Promise<number> { "use server"; return 1; }\n';
  const W_WRITES = "export const w = 1;\n(globalThis as any).__w = 1;\n";
  const STORE_FILES = Object.freeze({
    "app/main.tsx": MAIN,
    "app/total.ts": VALID_TOTAL,
    "app/api.ts": READS_W,
    "app/w.ts": "export const w = 1;\n",
  });
  const coldStoreRefusal = async () => {
    const fresh = await harness();
    const cold = refusal(
      await fresh.host.authoring.assess(
        openingOf(fresh, { ...STORE_FILES, "app/api.ts": NO_W, "app/w.ts": W_WRITES }),
        new AbortController().signal,
      ),
    );
    expect(cold).toMatchObject([{ code: "KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE" }]);
    return cold;
  };

  // The resubmitted change reuses the refused attempt's server analysis (a cutoff hit).
  it("refuses a resubmitted refused change from the reused server analysis, as cold", async () => {
    const cold = await coldStoreRefusal();
    const h = await harness();
    await accept(
      h,
      await h.host.authoring.assess(openingOf(h, STORE_FILES), new AbortController().signal),
    );
    const edit = () =>
      change(h, [
        { operation: "replace-source-unit", path: "app/api.ts", after: NO_W },
        { operation: "replace-source-unit", path: "app/w.ts", after: W_WRITES },
      ]);
    expect(
      refusal(await h.host.authoring.assess(await edit(), new AbortController().signal)),
    ).toEqual(cold);
    const request = await edit();
    const { result, counts } = await counting(() =>
      h.host.authoring.assess(request, new AbortController().signal),
    );
    expect(counts.get("service.server-analysis.cutoff")).toBe(1);
    expect(refusal(result)).toEqual(cold);
  }, 180_000);

  // The same change derived from a kept tip that already dropped the import; the reuse audit
  // (KARST_REUSE_ASSERT) prepares it from the accepted revision too.
  it("refuses the change chained from a kept tip, as cold", async () => {
    const cold = await coldStoreRefusal();
    const h = await harness();
    await accept(
      h,
      await h.host.authoring.assess(openingOf(h, STORE_FILES), new AbortController().signal),
    );
    const tip = ready(
      await h.host.authoring.assess(
        await change(h, [{ operation: "replace-source-unit", path: "app/api.ts", after: NO_W }]),
        new AbortController().signal,
      ),
    );
    expect(keepProjectAuthoringAttemptV1(h.host.authoring, tip.candidate, () => {})).toBe(true);
    const request = await change(h, [
      { operation: "replace-source-unit", path: "app/api.ts", after: NO_W },
      { operation: "replace-source-unit", path: "app/w.ts", after: W_WRITES },
    ]);
    const chained = await h.host.authoring.assess(
      { ...request, derivationBasis: tip.candidate },
      new AbortController().signal,
    );
    expect(refusal(chained)).toEqual(cold);
    await abandonProjectAuthoringAttemptV1(h.host.authoring, tip.candidate);
  }, 180_000);
});

// T4: the checker's `virtual:file-routes` declaration follows `routing.pages: "files"`, which the
// context binds, so a successor adding the first `@solidjs/router/fs` import keeps the context.
it("admits the first file-routes import of a file-pages project under the accepted context", async () => {
  const { id: _id, ...unresolved } = baseContext();
  const base = resolvedDerivationContextV1({
    ...unresolved,
    admissionConfiguration: Object.freeze({
      ...unresolved.admissionConfiguration,
      routing: Object.freeze({ directory: "app/routes", pages: "files" as const }),
    }),
  });
  const h = await harness(undefined, false, false, base);
  const main = (router: boolean) =>
    router
      ? 'import { Router } from "./router";\nexport function App() { return <main><Router /></main>; }\n'
      : "export function App() { return <main>home</main>; }\n";
  // No page yet, so no Router root is required.
  const files = Object.freeze([
    Object.freeze({ path: "app/main.tsx", kind: "module" as const, bytes: E.encode(main(false)) }),
  ]);
  await accept(
    h,
    await h.host.authoring.assess(
      Object.freeze({
        kind: "project-opening" as const,
        source: Object.freeze({ revision: 1 as const, files }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: h.context,
      }),
      new AbortController().signal,
    ),
  );
  const contextId = h.history.accepted()!.derivationAuthority.derivationContextId;
  const request = await change(h, [
    {
      operation: "create-source-unit",
      path: "app/routes/index.tsx",
      after: "export default function Home() { return <h1>Home</h1>; }\n",
    },
    {
      operation: "create-source-unit",
      path: "app/router.ts",
      after:
        'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
        'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
    },
    { operation: "replace-source-unit", path: "app/main.tsx", after: main(true) },
  ]);
  const assessment = ready(await h.host.authoring.assess(request, new AbortController().signal));
  expect(assessment.candidate.prepared.derivationContextId).toBe(contextId);
  expect(assessment.candidate.prepared.ecosystem?.sortedRequestedSpecifiers).toContain(
    "@solidjs/router/fs",
  );
  await expectWarmEqualsCold(h, await accept(h, assessment));
}, 180_000);

it("lets the installed checker own compiled component unions, nested callbacks, optional callbacks, children and aliases", async () => {
  const h = await harness();
  const source = [
    'import { createSignal } from "solid-js";',
    "type LocalAlias = { title: string };",
    "function UnionCard(props: { value: string | number }) { return <span>{props.value}</span>; }",
    "function NestedCard(props: { config: { cb: (value: string) => void } }) { return <span>nested</span>; }",
    "function OptionalCard(props: { onChange: (value?: string) => void }) { return <span>optional</span>; }",
    "function ChildCard(props: { children?: string }) { return <span>{props.children}</span>; }",
    "function AliasCard(props: LocalAlias) { return <span>{props.title}</span>; }",
    "const config = { cb: (value: string) => {} };",
    "const badConfig = { cb: 3 };",
    "const wrong = 3;",
    'export function App() { const [n] = createSignal(1); return <main><UnionCard value={n()} /><NestedCard config={config} /><OptionalCard onChange={() => {}} /><ChildCard>hello</ChildCard><AliasCard title="ok" /></main>; }',
    "",
  ].join("\n");
  const admitted = await h.host.authoring.assess(
    opening(h, VALID_TOTAL, source),
    new AbortController().signal,
  );
  await accept(h, admitted);
  const canonical = await acceptedText(h, "app/main.tsx");
  for (const [label, pattern, replacement] of [
    ["union", /<UnionCard\b[^>]*\/>/u, "<UnionCard value={true} />"],
    ["nested callback", /<NestedCard\b[^>]*\/>/u, "<NestedCard config={badConfig} />"],
    ["optional callback", /<OptionalCard\b[\s\S]*?\/>/u, "<OptionalCard onChange={wrong} />"],
    ["typed children", /<ChildCard>hello<\/ChildCard>/u, "<ChildCard>{3}</ChildCard>"],
    ["local alias", /<AliasCard\b[^>]*\/>/u, "<AliasCard title={3} />"],
  ] as const) {
    const edited = canonical.replace(pattern, replacement);
    expect(edited, `${label} fixture must replace a canonical call`).not.toBe(canonical);
    const mark = events.log.length;
    const result = await h.host.authoring.assess(
      await change(h, [
        {
          operation: "replace-source-unit",
          path: "app/main.tsx",
          after: edited,
        },
      ]),
      new AbortController().signal,
    );
    expect(result.kind, label).toBe("refused");
    if (result.kind !== "refused") continue;
    if (!("diagnostics" in result)) throw new Error(`${label}: expected compiler diagnostic`);
    const diagnostic = result.diagnostics[0] as
      | { readonly code?: string; readonly fault?: string }
      | undefined;
    expect(diagnostic?.fault, label).toBe("user");
    expect(diagnostic?.code, label).not.toBe("KST_ELEMENT_BINDING_INVALID");
    expect(since(mark).checks, label).toBe(1);
    expectNoPublication(result, since(mark));
  }
});

it("lets the installed checker own ordinary props on all five platform controls", async () => {
  const h = await harness();
  const main = [
    'import { Show, For, Switch, Loading, Errored } from "solid-js";',
    'import type { PanelProps } from "./types";',
    "export function App(props: PanelProps) { return <main><Show when={props.ready}><span>yes</span></Show><For each={props.rows}>{(row) => <span>{row}</span>}</For><Switch><span>match</span></Switch><Loading on={props.route}><span>loading</span></Loading><Errored fallback={<span>error</span>}><span>ok</span></Errored></main>; }",
    "",
  ].join("\n");
  const base = opening(h, VALID_TOTAL, main);
  const source = Object.freeze({
    ...base.source,
    files: Object.freeze([
      ...base.source.files,
      Object.freeze({
        path: "app/types.ts",
        kind: "module" as const,
        bytes: E.encode(
          'import type { Accessor } from "solid-js"; export type PanelProps = { ready: Accessor<boolean>; route: string; rows: number[] };\n',
        ),
      }),
    ]),
  });
  await accept(h, await h.host.authoring.assess({ ...base, source }, new AbortController().signal));
  const canonical = await acceptedText(h, "app/main.tsx");
  for (const tag of ["Show", "For", "Switch", "Loading", "Errored"] as const) {
    const edited = canonical.replace(new RegExp(`<${tag}(?=[\\s>])`, "u"), `<${tag} bogus`);
    expect(edited, `${tag} fixture must replace a canonical tag`).not.toBe(canonical);
    const mark = events.log.length;
    const result = await h.host.authoring.assess(
      await change(h, [
        {
          operation: "replace-source-unit",
          path: "app/main.tsx",
          after: edited,
        },
      ]),
      new AbortController().signal,
    );
    expect(result.kind, tag).toBe("refused");
    if (result.kind !== "refused") continue;
    if (!("diagnostics" in result)) throw new Error(`${tag}: expected compiler diagnostic`);
    const diagnostic = result.diagnostics[0] as
      | { readonly code?: string; readonly fault?: string }
      | undefined;
    expect(diagnostic?.fault, tag).toBe("user");
    expect(diagnostic?.code, tag).not.toBe("KST_ELEMENT_BINDING_INVALID");
    expect(since(mark).checks, tag).toBe(1);
    expectNoPublication(result, since(mark));
  }
});

it("re-checks the users of a type-only import of a value when that value changes", async () => {
  const h = await harness();
  const mails = (field: string) => `export const mails = [{ id: "1", ${field}: "a" }];\n`;
  const main = [
    'import "./styles.css";',
    'import type { mails } from "./total";',
    'import { second } from "./inline";',
    "type Mail = (typeof mails)[number];",
    'const first: Mail = { id: "1", name: "a" };',
    'export function App() { return <main class="p-4">{first.name}{second.name}</main>; }',
    "",
  ].join("\n");
  const base = opening(h, mails("name"), main);
  const source = Object.freeze({
    ...base.source,
    files: Object.freeze([
      ...base.source.files,
      Object.freeze({
        path: "app/inline.ts",
        kind: "module" as const,
        bytes: E.encode(
          [
            'import { type mails } from "./total";',
            'export const second: (typeof mails)[number] = { id: "2", name: "b" };',
            "",
          ].join("\n"),
        ),
      }),
    ]),
  });
  const accepted = await accept(
    h,
    await h.host.authoring.assess({ ...base, source }, new AbortController().signal),
  );
  // Both spellings are stored as authored.
  expect(await acceptedText(h, "app/main.tsx")).toContain('import type { mails } from "./total";');
  expect(await acceptedText(h, "app/inline.ts")).toContain('import { type mails } from "./total";');

  // Only the declaring module changes; each importer's use of the old shape is refused.
  const mark = events.log.length;
  const refused = await h.host.authoring.assess(
    await change(h, [
      {
        operation: "replace-source-unit",
        path: "app/total.ts",
        after: mails("title"),
      },
    ]),
    new AbortController().signal,
  );
  expect(refused.kind).toBe("refused");
  if (refused.kind !== "refused" || !("diagnostics" in refused))
    throw new Error(JSON.stringify(refused));
  const diagnostics = refused.diagnostics as readonly {
    readonly code?: string;
    readonly repair?: { readonly params?: { readonly candidateFile?: string } };
  }[];
  expect(diagnostics.every((diagnostic) => diagnostic.code === "KST_TYPE_ERROR")).toBe(true);
  expect(
    [...new Set(diagnostics.map((diagnostic) => diagnostic.repair?.params?.candidateFile))].sort(),
  ).toEqual(["app/inline.ts", "app/main.tsx"]);
  expect(since(mark).checks).toBe(1);
  expectNoPublication(refused, since(mark));
  expect(h.history.accepted()).toEqual(accepted);
}, 180_000);

// An interpreted client qualifies during addressed owner preparation, before the check starts. Its
// user-fault admission refusal waits for emission, so the check still runs: the draft receives its
// type errors and every admission row in one round, as on the complete path. Nothing is accepted.
describe("a warm interpreted client edit refused by admission", () => {
  const INTERPRETED_MAIN =
    'import { total } from "./total";\nexport function App() { return <main>{total}</main>; }\n';
  // `NaN = 1` type-checks (`declare var NaN: number`) but writes an interpreter row.
  const WRITES =
    'import { total } from "./total";\nfunction go() { NaN = 1; Infinity = 2; }\n' +
    "export function App() { return <main><button onClick={go}>go</button>{total}</main>; }\n";
  const assigned = (binding: string) =>
    expect.objectContaining({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      fault: "user",
      file: "app/main.tsx",
      message: `KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: ${binding} in app/main.tsx (ambient-assignment)`,
      repair: {
        id: "choose-supported-execution-profile",
        params: expect.objectContaining({
          reason: "unsupported-construct",
          kind: "ambient-assignment",
          binding,
        }),
      },
    });

  async function interpretedHarness() {
    const h = await harness(undefined, false, false, baseContext(true));
    const accepted = await accept(
      h,
      await h.host.authoring.assess(
        opening(h, VALID_TOTAL, INTERPRETED_MAIN),
        new AbortController().signal,
      ),
    );
    return { h, accepted };
  }

  it("reports the type errors first, then every admission row", async () => {
    const { h, accepted } = await interpretedHarness();
    const mark = events.log.length;
    const refused = await h.host.authoring.assess(
      await change(h, [
        { operation: "replace-source-unit", path: "app/main.tsx", after: WRITES },
        {
          operation: "replace-source-unit",
          path: "app/total.ts",
          after: 'export const total: number = "one";\n',
        },
      ]),
      new AbortController().signal,
    );
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          fault: "user",
          repair: expect.objectContaining({
            params: expect.objectContaining({ tsCode: 2322, candidateFile: "app/total.ts" }),
          }),
        }),
        assigned("Infinity"),
        assigned("NaN"),
      ],
    });
    if (!("diagnostics" in refused)) throw new Error(JSON.stringify(refused));
    expect(refused.diagnostics).toHaveLength(3);
    const observed = since(mark);
    expect(observed.checks).toBe(1);
    expect(observed.emissions).toEqual([]);
    expectNoPublication(refused, observed);
    expect(h.history.accepted()).toEqual(accepted);
  }, 180_000);

  it("refuses with the admission rows alone when the check passes", async () => {
    const { h, accepted } = await interpretedHarness();
    const mark = events.log.length;
    const refused = await h.host.authoring.assess(
      await change(h, [{ operation: "replace-source-unit", path: "app/main.tsx", after: WRITES }]),
      new AbortController().signal,
    );
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [assigned("Infinity"), assigned("NaN")],
    });
    if (!("diagnostics" in refused)) throw new Error(JSON.stringify(refused));
    expect(refused.diagnostics).toHaveLength(2);
    const observed = since(mark);
    expect(observed.checks).toBe(1);
    expect(observed.verdicts).toBe(1);
    expect(observed.emissions).toEqual([]);
    // The passing verdict is abandoned, never accepted.
    expect(observed.events).toContain("settle:abandoned");
    expectNoPublication(refused, observed);
    expect(h.history.accepted()).toEqual(accepted);
  }, 180_000);
});
