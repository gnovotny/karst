import { SolidCatalogSurface } from "../src/solid-catalog-surface.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { InstalledCheckerVerdictProofV1 } from "@karst/ts-checker";
import { asReleaseImageId } from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import {
  emptyProjectInstalledCheckerWorkV1,
  type ProjectInstalledCheckerCheckAttemptV1,
  type ProjectInstalledCheckerVerdictProviderV1,
} from "../src/project-installed-checker-verdict.js";
import {
  createProjectRevisionPreparer,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerProviderV1,
} from "../src/project-revision-preparer-join.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import type { ProjectOwnerOutputsV1 } from "../src/project-owner-outputs.js";
import { installClientTransformPort } from "@karst/client-compiler/session-compile";
import { inProcessClientTransformPort } from "../../client-compiler/src/compile/client-transform-port.js";
import { BOUNDED_SERVER_NF_PROFILE, NfPublicationError } from "../src/publish.js";
import { resolvedDerivationContextV1 } from "../src/project-revision-codecs.js";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import {
  claimEcosystemBuilder,
  context,
  E,
  t3jStyleProvider,
  unusedRecovery,
} from "./project-preparation-fixture.js";

// Control the verdict independently of real owner preparation/emission and style settlement.
const checker = vi.hoisted(() => ({
  value: undefined as ProjectInstalledCheckerVerdictProviderV1 | undefined,
}));
vi.mock("../src/project-installed-checker-verdict.js", async (original) => ({
  ...(await original<typeof import("../src/project-installed-checker-verdict.js")>()),
  createProjectInstalledCheckerVerdictProviderV1: () => checker.value!,
}));

// Observe (and optionally refuse) the server build where it starts; otherwise the real build runs.
const serverBuild = vi.hoisted(() => ({
  onStart: undefined as (() => void) | undefined,
  refusal: undefined as unknown,
}));
vi.mock("../src/publish.js", async (original) => {
  const actual = await original<typeof import("../src/publish.js")>();
  return {
    ...actual,
    buildPartitionedVersionArtifact: (
      ...args: Parameters<typeof actual.buildPartitionedVersionArtifact>
    ) => {
      serverBuild.onStart?.();
      if (serverBuild.refusal !== undefined) return Promise.reject(serverBuild.refusal);
      return actual.buildPartitionedVersionArtifact(...args);
    },
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const work = emptyProjectInstalledCheckerWorkV1();
const proof = {} as InstalledCheckerVerdictProofV1;
const checked = { kind: "checked", candidate: proof, work } as const;
const diagnostic = {
  code: "KST_TYPE_ERROR",
  fault: "user",
  message: "controlled type error",
  tsCode: 2322,
  repair: { id: "resolve-type-error", params: { tsCode: 2322 } },
} as const;
let realOwners: ColdPreparationOwnerProviderV1;
/** Every client image id `clientPorts.publish` answered, in order. */
const publishedImageIds: string[] = [];
const ownerProvider = (clientEcosystemBuilder: EcosystemBundleBuilder) =>
  createProjectOwnerProviderV1({
    projectId: "overlap",
    tenantId: "overlap",
    activationId: `b3:${"a".repeat(64)}`,
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    clientEcosystemBuilder,
    clientPorts: {
      publish: async (modules) => {
        const imageId = asReleaseImageId(
          hashCanonicalId("b3:", E.encode(modules.map((m) => m.hash).join("\0"))),
        );
        publishedImageIds.push(imageId);
        return { imageId };
      },
    },
    sourceRosterHead: (projectId) => ({
      sessionId: "overlap",
      walEpoch: "epoch",
      seq: 0,
      projectId,
    }),
  });
beforeAll(async () => {
  realOwners = ownerProvider(await claimEcosystemBuilder());
}, 30_000);

const OPENING = {
  context: context(),
  files: [
    {
      path: "app/main.tsx",
      kind: "module" as const,
      bytes: E.encode(
        'import "./styles.css"; export function App() { return <div class="p-4">hello</div>; }',
      ),
    },
    {
      path: "app/styles.css",
      kind: "stylesheet" as const,
      bytes: E.encode(".p-4 { padding: 1rem; }"),
    },
  ],
};

function start(
  emissionFault = false,
  cleanupFault = false,
  opening = OPENING,
  controller = new AbortController(),
  urlImports?: Parameters<typeof createProjectRevisionPreparer>[0]["urlImports"],
  owners = realOwners,
) {
  const verdict = deferred<ProjectInstalledCheckerCheckAttemptV1>();
  const emitted = deferred<void>();
  const releaseEmission = deferred<void>();
  const style = t3jStyleProvider();
  const emits = { count: 0 };
  /** The owners of every emission that prepared, in order. */
  const emittedOwners: ProjectOwnerOutputsV1[] = [];
  const ownerPrepare = vi.fn(owners.prepare);
  if (cleanupFault)
    style.discardFrontier.mockImplementationOnce(() => {
      throw new Error("controlled cleanup failure");
    });
  const settle = vi.fn<ProjectInstalledCheckerVerdictProviderV1["settle"]>(async () => ({
    kind: "settled",
    work,
  }));
  const reset = vi.fn(async () => {});
  /** The signals the checker branch received. */
  const checkerSignals: AbortSignal[] = [];
  const opening_ = vi.fn((_facts: unknown, _targets: unknown, signal: AbortSignal) => {
    checkerSignals.push(signal);
    return verdict.promise;
  });
  checker.value = {
    select: async (sortedRequestedSpecifiers, context) => ({
      sortedRequestedSpecifiers,
      context,
      authorityChanged: false,
      work,
      evidence: null,
    }),
    opening: opening_ as never,
    adopting: () => verdict.promise,
    successor: () => verdict.promise,
    // Openings check after owner preparation.
    earlySuccessor: () => {
      throw new Error("unexpected early check");
    },
    earlyTargetsHold: () => {
      throw new Error("unexpected early check");
    },
    settle,
    reset,
    retainsAccepted: () => false,
    chainable: () => false,
    checkIsolated: () => {
      throw new Error("unexpected complete-check audit");
    },
  };
  const composition = createProjectRevisionPreparer({
    // The factory is deliberately unused by the controlled verdict provider.
    installedChecker: {
      select: () => {
        throw new Error("unexpected backend selection");
      },
    },
    facts: {
      readCatalogRecords: () => new Map(),
      accepted: () => null,
      loadAccepted: async () => ({ kind: "missing" }),
    },
    owners: {
      ...owners,
      prepare: ownerPrepare,
      async emit(...args): Promise<ColdPreparationOwnerAttemptV1> {
        emits.count++;
        // A real refusal settles only after release, like a controlled fault.
        const result = emissionFault
          ? undefined
          : await owners.emit(...args).then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
        if (result !== undefined && "value" in result && result.value.kind === "prepared")
          emittedOwners.push(result.value.owners);
        emitted.resolve();
        await releaseEmission.promise;
        if (emissionFault) throw new Error("controlled emission failure");
        if ("error" in result!) throw result.error;
        return result!.value;
      },
    },
    solidCatalog: SolidCatalogSurface.open(),
    style: style.provider,
    recovery: unusedRecovery,
    ...(urlImports === undefined ? {} : { urlImports }),
  });
  let finished = false;
  const pending = composition.preparer
    .prepare(
      {
        kind: "project-opening",
        derivationContext: opening.context,
        source: { revision: 1, files: opening.files },
        assets: { revision: 1, assets: [] },
      },
      controller.signal,
    )
    .then((attempt) => {
      finished = true;
      return attempt;
    });
  return {
    composition,
    verdict,
    emitted,
    releaseEmission,
    style,
    settle,
    reset,
    controller,
    pending,
    finished: () => finished,
    checkerSignals,
    opening: opening_,
    emits,
    emittedOwners,
    ownerPrepare,
  };
}

it("emits while the verdict is pending but cannot expose a prepared revision until it passes", async () => {
  const h = start();
  await h.emitted.promise;
  expect(h.finished()).toBe(false);
  expect(h.settle).not.toHaveBeenCalled();
  h.releaseEmission.resolve();
  h.verdict.resolve(checked);
  const result = await h.pending;
  expect(result.outcome.kind).toBe("prepared");
  if (result.outcome.kind !== "prepared") throw new Error(JSON.stringify(result.outcome));
  expect(h.composition.preparedHandoff(result.outcome.revision)).toBeDefined();
  await h.composition.settlement.settle(result.outcome.revision, {
    kind: "not-committed",
    preparedRevisionId: result.outcome.revision.preparedId,
  });
  expect(h.settle).toHaveBeenCalledWith(proof, "abandoned");
  expect(h.style.discardFrontier).toHaveBeenCalledOnce();
}, 30_000);

it.each(["refused", "held", "cold-required", "throws", "cancelled"] as const)(
  "settles speculative emission and discards its style when the verdict %s",
  async (kind) => {
    const h = start();
    await h.emitted.promise;
    if (kind === "throws") h.verdict.reject(new Error("controlled checker failure"));
    else if (kind === "cold-required") h.verdict.resolve({ kind, work });
    else {
      if (kind === "cancelled") h.controller.abort();
      h.verdict.resolve({
        kind: kind === "cancelled" ? "held" : kind,
        diagnostics: [diagnostic],
        work,
      });
    }
    await Promise.resolve();
    expect(h.finished()).toBe(false);
    h.releaseEmission.resolve();
    const result = await h.pending;
    expect(result.outcome.kind).toBe(kind === "throws" ? "held" : kind);
    expect(result.outcome).not.toHaveProperty("revision");
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.style.discardFrontier).toHaveBeenCalledOnce();
    expect(h.style.promoteFrontier).not.toHaveBeenCalled();
    if (kind === "throws") expect(h.reset).toHaveBeenCalledOnce();
  },
  30_000,
);

it("abandons a successful verdict and discards style after speculative emission throws", async () => {
  const h = start(true);
  await h.emitted.promise;
  h.releaseEmission.resolve();
  h.verdict.resolve(checked);
  const result = await h.pending;
  expect(result.outcome).toMatchObject({
    kind: "held",
    diagnostics: [{ message: "controlled emission failure" }],
  });
  expect(h.settle).toHaveBeenCalledWith(proof, "abandoned");
  expect(h.style.discardFrontier).toHaveBeenCalledOnce();
  expect(h.style.promoteFrontier).not.toHaveBeenCalled();
});

it.each(["refused", "held", "cold-required", "cancelled"] as const)(
  "preserves checker %s when speculative emission fails but cleanup succeeds",
  async (kind) => {
    const h = start(true);
    await h.emitted.promise;
    if (kind === "cancelled") h.controller.abort();
    h.verdict.resolve(
      kind === "cold-required"
        ? { kind, work }
        : { kind: kind === "cancelled" ? "held" : kind, diagnostics: [diagnostic], work },
    );
    h.releaseEmission.resolve();
    const result = await h.pending;
    expect(result.outcome.kind).toBe(kind);
    if (kind === "refused" || kind === "held") {
      expect(result.outcome).toMatchObject({ diagnostics: [{ message: "controlled type error" }] });
      if (!("diagnostics" in result.outcome)) throw new Error("checker diagnostics required");
      expect(result.outcome.diagnostics).toHaveLength(1);
    } else {
      expect(result.outcome).not.toHaveProperty("diagnostics");
    }
    expect(h.style.discardFrontier).toHaveBeenCalledOnce();
    expect(h.style.promoteFrontier).not.toHaveBeenCalled();
    expect(result.outcome).not.toHaveProperty("revision");
  },
  30_000,
);

it.each([false, true])(
  "holds a cold-required checker on cleanup failure (emission failure: %s)",
  async (emissionFault) => {
    const h = start(emissionFault, true);
    await h.emitted.promise;
    h.verdict.resolve({ kind: "cold-required", work });
    h.releaseEmission.resolve();
    const result = await h.pending;
    expect(result.outcome).toMatchObject({
      kind: "held",
      diagnostics: [{ message: "controlled cleanup failure" }],
    });
    if (!("diagnostics" in result.outcome)) throw new Error("cleanup diagnostics required");
    expect(result.outcome.diagnostics).toHaveLength(1);
    expect(h.style.promoteFrontier).not.toHaveBeenCalled();
    expect(result.outcome).not.toHaveProperty("revision");
  },
);

// Session close (recovery, startup admission) aborts a preparation part-way.
describe("a preparation aborted part-way", () => {
  it("the checker branch never sees the preparation's abort: a verdict checked after the abort is abandoned and the outcome is cancelled", async () => {
    const h = start();
    await h.emitted.promise;
    h.controller.abort();
    h.releaseEmission.resolve();
    h.verdict.resolve(checked);
    const result = await h.pending;
    expect(result.outcome).toEqual({ kind: "cancelled" });
    expect(h.checkerSignals).toHaveLength(1);
    expect(h.checkerSignals[0]!.aborted).toBe(false);
    expect(h.settle).toHaveBeenCalledExactlyOnceWith(proof, "abandoned");
    expect(h.style.discardFrontier).toHaveBeenCalledOnce();
    expect(h.style.promoteFrontier).not.toHaveBeenCalled();
  }, 30_000);

  it("an abort that lands while the facts derive is read before owner preparation: cancelled, nothing emitted, the core revision released", async () => {
    const controller = new AbortController();
    const opening = {
      ...OPENING,
      files: OPENING.files.map((file) =>
        file.kind === "module"
          ? {
              ...file,
              bytes: E.encode(
                'import "./styles.css"; import x from "https://cdn.example/x.js"; export function App() { return <div class="p-4">{String(x)}</div>; }',
              ),
            }
          : file,
      ),
    };
    // The project's URL import rule runs inside normalization, after derivation's own abort
    // checks: the abort lands there, and the reads after derivation find it.
    const h = start(false, false, opening, controller, () => {
      controller.abort();
      return undefined;
    });
    const result = await h.pending;
    expect(result.outcome).toEqual({ kind: "cancelled" });
    expect(h.ownerPrepare).not.toHaveBeenCalled();
    expect(h.emits.count).toBe(0);
    expect(h.opening).not.toHaveBeenCalled();
    expect(h.settle).not.toHaveBeenCalled();
    // Nothing is held: the same preparer prepares to the end afterwards.
    h.releaseEmission.resolve();
    h.verdict.resolve(checked);
    const again = await h.composition.preparer.prepare(
      {
        kind: "project-opening",
        derivationContext: OPENING.context,
        source: { revision: 1, files: OPENING.files },
        assets: { revision: 1, assets: [] },
      },
      new AbortController().signal,
    );
    expect(again.outcome.kind).toBe("prepared");
    if (again.outcome.kind !== "prepared") throw new Error(JSON.stringify(again.outcome));
    expect(h.emits.count).toBe(1);
    await h.composition.settlement.settle(again.outcome.revision, {
      kind: "not-committed",
      preparedRevisionId: again.outcome.revision.preparedId,
    });
  }, 30_000);

  it("an abort while a client compile reply is pending stops the compile at that reply: cancelled, never held, style discarded, the verdict abandoned", async () => {
    // A source no earlier case compiled, so its declaration jobs are issued, not reused.
    const opening = {
      ...OPENING,
      files: OPENING.files.map((file) =>
        file.kind === "module"
          ? {
              ...file,
              bytes: E.encode(
                'import "./styles.css"; export function App() { return <div class="p-4">stopped</div>; }',
              ),
            }
          : file,
      ),
    };
    const firstJob = deferred<void>();
    const releaseFirst = deferred<void>();
    let jobs = 0;
    const restore = installClientTransformPort({
      run(op, input) {
        if (op !== "compileDeclaration" || jobs++ > 0)
          return inProcessClientTransformPort.run(op, input);
        firstJob.resolve();
        return releaseFirst.promise.then(() => inProcessClientTransformPort.run(op, input));
      },
    });
    const marks: unknown[] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: () => undefined,
      span: () => undefined,
      mark: (name: string, fields?: unknown) => marks.push({ name, ...(fields as object) }),
    };
    try {
      const controller = new AbortController();
      const h = start(false, false, opening, controller);
      await firstJob.promise;
      controller.abort();
      releaseFirst.resolve();
      await h.emitted.promise;
      h.releaseEmission.resolve();
      h.verdict.resolve(checked);
      const result = await h.pending;
      expect(result.outcome).toEqual({ kind: "cancelled" });
      // The compile read the abort at the pending reply, not at the checkpoint after emission.
      expect(marks).toContainEqual({
        name: "client-executor.emit.cancelled",
        step: "compile-reply",
      });
      expect(h.settle).toHaveBeenCalledExactlyOnceWith(proof, "abandoned");
      expect(h.style.discardFrontier).toHaveBeenCalledOnce();
      expect(h.style.promoteFrontier).not.toHaveBeenCalled();

      // Every job the stopped compile sent ran out and was kept: the next preparation of the same
      // source sends none and prepares.
      const issued = jobs;
      const again = await h.composition.preparer.prepare(
        {
          kind: "project-opening",
          derivationContext: opening.context,
          source: { revision: 1, files: opening.files },
          assets: { revision: 1, assets: [] },
        },
        new AbortController().signal,
      );
      expect(again.outcome.kind).toBe("prepared");
      if (again.outcome.kind !== "prepared") throw new Error(JSON.stringify(again.outcome));
      expect(jobs).toBe(issued);
      await h.composition.settlement.settle(again.outcome.revision, {
        kind: "not-committed",
        preparedRevisionId: again.outcome.revision.preparedId,
      });
    } finally {
      restore();
      delete holder.__karstWorkSinkV1;
    }
  }, 30_000);
});

// Interpreter admission of the client refuses inside emission. Every refused row reports, and a
// type-check refusal does not hide them: admission does not depend on a passing check. The gate
// already refuses unknown client names (KST_UNRESOLVED_IDENTIFIER), so the rows here are uncallable ambient rows.
describe("an interpreted client refused during emission", () => {
  const { id: _id, ...base } = context();
  const refusedCalls = {
    context: resolvedDerivationContextV1({
      ...base,
      admissionConfiguration: {
        ...base.admissionConfiguration,
        defaultExecutor: { client: "interpreter", server: "esm" },
      },
    }),
    files: [
      {
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          "function go() { NaN(); Infinity(); }\nexport function App() { return <button onClick={go}>go</button>; }",
        ),
      },
    ],
  };
  const uncallable = (binding: string) => ({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
    fault: "user",
    file: "app/main.tsx",
    message: `KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: ${binding} in app/main.tsx (uncallable-ambient)`,
    repair: {
      id: "choose-supported-execution-profile",
      params: {
        reason: "unsupported-construct",
        kind: "uncallable-ambient",
        binding,
        nodeId: expect.any(String),
      },
    },
  });

  it("reports every refused row with its binding and module path", async () => {
    const h = start(false, false, refusedCalls);
    await h.emitted.promise;
    h.releaseEmission.resolve();
    h.verdict.resolve(checked);
    const result = await h.pending;
    expect(result.outcome).toEqual({
      kind: "refused",
      diagnostics: [uncallable("Infinity"), uncallable("NaN")],
    });
    expect(h.settle).toHaveBeenCalledWith(proof, "abandoned");
  }, 30_000);

  it("reports the emission refusal beside the type-check refusal", async () => {
    const h = start(false, false, refusedCalls);
    await h.emitted.promise;
    h.releaseEmission.resolve();
    h.verdict.resolve({ kind: "refused", diagnostics: [diagnostic], work });
    const result = await h.pending;
    expect(result.outcome).toEqual({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({ code: "KST_TYPE_ERROR", message: "controlled type error" }),
        uncallable("Infinity"),
        uncallable("NaN"),
      ],
    });
  }, 30_000);
});

// A cold complete emission without a UI plan builds the server on this thread while the
// client-transform Worker compiles. The ecosystem link the compile waits on first may wait on I/O
// (the session stores its candidate), so the server build waits for the jobs, not for a turn.
describe("the overlapped complete emission", () => {
  let ioOwners: ColdPreparationOwnerProviderV1;
  let ecosystemCalls = 0;
  /** Aborted when the next ecosystem link starts. */
  let abortAtLink: AbortController | undefined;
  beforeAll(async () => {
    const base = await claimEcosystemBuilder();
    const io = Object.defineProperties(async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      ecosystemCalls++;
      abortAtLink?.abort();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return base(options);
    }, Object.getOwnPropertyDescriptors(base)) as EcosystemBundleBuilder;
    ioOwners = ownerProvider(io);
  }, 30_000);

  const openingWith = (text: string) => ({
    ...OPENING,
    files: OPENING.files.map((file) =>
      file.kind === "module"
        ? {
            ...file,
            bytes: E.encode(
              `import "./styles.css"; export function App() { return <div class="p-4">${text}</div>; }`,
            ),
          }
        : file,
    ),
  });

  /** Ordered work events: sink counts and spans, and the server build's start. */
  function observeOrder() {
    const events: string[] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => events.push(`count ${name} ${amount}`),
      span: (name: string) => events.push(`span ${name}`),
      mark: () => undefined,
    };
    serverBuild.onStart = () => events.push("server-build-start");
    return {
      events,
      stop: () => {
        delete holder.__karstWorkSinkV1;
        serverBuild.onStart = undefined;
      },
    };
  }

  it("sends the client compile jobs before the server build starts; a warm emission emits the same image and artifacts", async () => {
    // A source no earlier case compiled, so its jobs are sent, not reused.
    const opening = openingWith("ordered");
    const order = observeOrder();
    try {
      const beforeCold = publishedImageIds.length;
      const h = start(false, false, opening, undefined, undefined, ioOwners);
      await h.emitted.promise;
      h.releaseEmission.resolve();
      h.verdict.resolve(checked);
      const cold = await h.pending;
      expect(cold.outcome.kind).toBe("prepared");
      if (cold.outcome.kind !== "prepared") throw new Error(JSON.stringify(cold.outcome));
      expect(ecosystemCalls).toBeGreaterThan(0);
      const issued = order.events.findIndex((event) =>
        /^count client-executor\.compile-jobs\.issued [1-9]/u.test(event),
      );
      expect(issued).toBeGreaterThanOrEqual(0);
      expect(order.events.indexOf("server-build-start")).toBeGreaterThan(issued);
      const coldImages = publishedImageIds.slice(beforeCold);
      await h.composition.settlement.settle(cold.outcome.revision, {
        kind: "not-committed",
        preparedRevisionId: cold.outcome.revision.preparedId,
      });

      // Warm: every job output is reused and none is sent; the client image, both artifact
      // authorities and the prepared revision are the cold ones.
      order.events.length = 0;
      const beforeWarm = publishedImageIds.length;
      const warm = await h.composition.preparer.prepare(
        {
          kind: "project-opening",
          derivationContext: opening.context,
          source: { revision: 1, files: opening.files },
          assets: { revision: 1, assets: [] },
        },
        new AbortController().signal,
      );
      expect(warm.outcome.kind).toBe("prepared");
      if (warm.outcome.kind !== "prepared") throw new Error(JSON.stringify(warm.outcome));
      expect(order.events).toContain("count client-executor.compile-jobs.issued 0");
      expect(coldImages).toHaveLength(1);
      expect(publishedImageIds.slice(beforeWarm)).toEqual(coldImages);
      expect(h.emittedOwners).toHaveLength(2);
      const [coldOwners, warmOwners] = h.emittedOwners as [
        ProjectOwnerOutputsV1,
        ProjectOwnerOutputsV1,
      ];
      expect(warmOwners.client.artifactAuthorityId).toBe(coldOwners.client.artifactAuthorityId);
      expect(warmOwners.client.manifest.authorityId).toBe(coldOwners.client.manifest.authorityId);
      expect(warmOwners.server.artifactAuthorityId).toBe(coldOwners.server.artifactAuthorityId);
      expect(warm.outcome.revision.preparedId).toBe(cold.outcome.revision.preparedId);
      await h.composition.settlement.settle(warm.outcome.revision, {
        kind: "not-committed",
        preparedRevisionId: warm.outcome.revision.preparedId,
      });
    } finally {
      order.stop();
    }
  }, 30_000);

  it("an abort during the ecosystem link builds no server: cancelled", async () => {
    const opening = openingWith("aborted-at-link");
    const marks: unknown[] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: () => undefined,
      span: () => undefined,
      mark: (name: string, fields?: unknown) => marks.push({ name, ...(fields as object) }),
    };
    let serverBuilds = 0;
    serverBuild.onStart = () => serverBuilds++;
    const controller = new AbortController();
    abortAtLink = controller;
    try {
      const h = start(false, false, opening, controller, undefined, ioOwners);
      await h.emitted.promise;
      h.releaseEmission.resolve();
      h.verdict.resolve(checked);
      const result = await h.pending;
      expect(result.outcome).toEqual({ kind: "cancelled" });
      expect(marks).toContainEqual({ name: "client-executor.emit.cancelled", step: "ecosystem" });
      expect(serverBuilds).toBe(0);
    } finally {
      abortAtLink = undefined;
      serverBuild.onStart = undefined;
      delete holder.__karstWorkSinkV1;
    }
  }, 30_000);

  it("a server refusal while client jobs are in flight is the refusal, after every job settled", async () => {
    const opening = openingWith("refused-server");
    const serverStarted = deferred<void>();
    let sent = 0;
    let settled = 0;
    let inFlightAtServerStart = 0;
    const restore = installClientTransformPort({
      run(op, input) {
        sent++;
        // Each reply waits for the server build to start, so the refusal finds them in flight.
        const reply = serverStarted.promise.then(() => inProcessClientTransformPort.run(op, input));
        reply.then(
          () => settled++,
          () => settled++,
        );
        return reply;
      },
    });
    const row = {
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
      fault: "user" as const,
      reason: "unsupported-construct" as const,
      modulePath: "app/main.tsx",
      localName: "App",
      repair: {
        id: "choose-supported-execution-profile" as const,
        params: { reason: "unsupported-construct", binding: "App" },
      },
    };
    serverBuild.refusal = new NfPublicationError([row]);
    serverBuild.onStart = () => {
      inFlightAtServerStart = sent - settled;
      serverStarted.resolve();
    };
    try {
      const h = start(false, false, opening, undefined, undefined, ioOwners);
      await h.emitted.promise;
      h.releaseEmission.resolve();
      h.verdict.resolve(checked);
      const result = await h.pending;
      expect(result.outcome).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            file: "app/main.tsx",
            fault: "user",
          }),
        ],
      });
      expect(inFlightAtServerStart).toBeGreaterThan(0);
      expect(settled).toBe(sent);
      expect(h.settle).toHaveBeenCalledWith(proof, "abandoned");
    } finally {
      restore();
      serverBuild.refusal = undefined;
      serverBuild.onStart = undefined;
    }
  }, 30_000);
});
