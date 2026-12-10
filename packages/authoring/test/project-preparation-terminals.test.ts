import { SolidCatalogSurface } from "../src/solid-catalog-surface.js";
import { describe, expect, test, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { EffectsRejectError } from "@karst/nf-effects";

import { type ColdFactSnapshot } from "../src/project-revision-preparer.js";
import { type ProjectColdStyleProvider } from "../src/project-cold-style-provider.js";
import {
  createProjectRevisionPreparer,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerProviderV1,
} from "../src/project-revision-preparer-join.js";
import {
  checkerBackendSelector,
  checkerSelectionOwner,
  context,
  E,
  executionOwnersFor,
  t3jProjectSource,
  t3jStyleProvider,
  twoPhaseOwnersV1,
  unusedRecovery,
  useInstalledCheckerFixture,
} from "./project-preparation-fixture.js";

useInstalledCheckerFixture();

// The preparer's terminal arms: cancellation and settlement races discard the exact style
// frontier, owner terminals keep their public arm and work, and malformed input is refused.
describe("project preparation terminals", () => {
  test("discards a raw style settlement when cancellation wins after checked owner emission", async () => {
    const controller = new AbortController();
    const style = t3jStyleProvider();
    const installedChecker = checkerSelectionOwner();
    const openingContext = installedChecker.select(context()).context;
    const composition = createProjectRevisionPreparer({
      installedChecker: installedChecker.backendSelector,
      facts: {
        readCatalogRecords: () => new Map(),
        accepted: () => null,
        async loadAccepted() {
          return { kind: "missing" };
        },
      },
      owners: twoPhaseOwnersV1({
        async prepare(facts) {
          return {
            kind: "prepared" as const,
            owners: await executionOwnersFor(facts, { installedChecker }),
          };
        },
        async prepareAccepted(facts, acceptedHead) {
          return {
            kind: "prepared" as const,
            owners: await executionOwnersFor(facts, {
              installedChecker,
              authoredSiteHead: acceptedHead,
            }),
          };
        },
        onEmit() {
          controller.abort("cancel after exact execution owners");
        },
      }),
      solidCatalog: SolidCatalogSurface.open(),
      style: style.provider,
      recovery: unusedRecovery,
    });
    const attempt = await composition.preparer.prepare(
      {
        kind: "project-opening",
        source: t3jProjectSource(),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: openingContext,
      },
      controller.signal,
    );

    expect(attempt.outcome).toEqual({ kind: "cancelled" });
    expect(attempt.work).toMatchObject({ tailwindBuilds: 1, lightningPasses: 2 });
    expect(style.discardFrontier).toHaveBeenCalledTimes(1);
  }, 30_000);

  test("discards the exact raw style settlement when cancellation wins immediately after style preparation", async () => {
    const controller = new AbortController();
    const style = t3jStyleProvider({ abortAfterPrepare: controller });
    const cancelledCheck = vi.fn();
    // Hold the checker until style aborts, proving both speculative branches settle. The checker
    // runs on its own signal, which never aborts; the preparation reads its abort after the verdict.
    const owners = vi.fn<ColdPreparationOwnerProviderV1["prepare"]>(async (facts) =>
      Object.freeze({
        kind: "prepared" as const,
        prepared: Object.freeze({
          facts,
          scope: "complete" as const,
          requestedEcosystemSpecifiers: Object.freeze(["@solidjs/router"]),
          executable: null,
        }),
      }),
    );
    const emit = vi.fn<ColdPreparationOwnerProviderV1["emit"]>();
    const installedChecker = checkerSelectionOwner();
    const openingContext = installedChecker.select(context()).context;
    const composition = createProjectRevisionPreparer({
      installedChecker: {
        async select(specifiers, context) {
          const selected = await installedChecker.backendSelector.select(specifiers, context);
          return {
            ...selected,
            factory: {
              ...selected.factory,
              async create() {
                const created = await selected.factory.create();
                if (created.kind !== "ready") return created;
                const backend = created.backend;
                return {
                  ...created,
                  backend: {
                    authorityId: backend.authorityId,
                    async open(...args: Parameters<typeof backend.open>) {
                      const signal = args[1]!;
                      if (!controller.signal.aborted) {
                        await new Promise<void>((resolve) => {
                          controller.signal.addEventListener("abort", () => resolve(), {
                            once: true,
                          });
                        });
                      }
                      const result = await backend.open(...args);
                      cancelledCheck({ aborted: signal.aborted, result });
                      return result;
                    },
                    adopt: backend.adopt.bind(backend),
                    prepare: backend.prepare.bind(backend),
                    settle: backend.settle.bind(backend),
                    close: backend.close.bind(backend),
                    get closed() {
                      return backend.closed;
                    },
                  },
                };
              },
            },
          };
        },
      },
      facts: {
        readCatalogRecords: () => new Map(),
        accepted: () => null,
        async loadAccepted() {
          return { kind: "missing" };
        },
      },
      owners: {
        prepare: owners,
        prepareAccepted: vi.fn<ColdPreparationOwnerProviderV1["prepareAccepted"]>(),
        emit,
      },
      solidCatalog: SolidCatalogSurface.open(),
      style: style.provider,
      recovery: unusedRecovery,
    });
    const attempt = await composition.preparer.prepare(
      {
        kind: "project-opening",
        source: t3jProjectSource(),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: openingContext,
      },
      controller.signal,
    );

    expect(attempt.outcome).toEqual({ kind: "cancelled" });
    expect(owners).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
    expect(style.discardFrontier).toHaveBeenCalledTimes(1);
    // The request in flight is not aborted: it reaches its verdict, then the preparation abandons it.
    expect(cancelledCheck).toHaveBeenCalledExactlyOnceWith({
      aborted: false,
      result: expect.objectContaining({ kind: "checked" }),
    });
    expect(style.promoteFrontier).not.toHaveBeenCalled();
    expect(attempt.outcome).not.toHaveProperty("revision");
    expect(attempt.work.installedChecker?.checks).toHaveLength(1);
    // The checked candidate is abandoned through the checker (K4), so the next preparation finds
    // no candidate left unsettled.
    expect(attempt.work.installedChecker?.settlements).toHaveLength(1);
  }, 30_000);

  test("discards the exact bound style frontier when settlement names another Prepared Revision", async () => {
    const style = t3jStyleProvider();
    const installedChecker = checkerSelectionOwner();
    const openingContext = installedChecker.select(context()).context;
    const composition = createProjectRevisionPreparer({
      installedChecker: installedChecker.backendSelector,
      facts: {
        readCatalogRecords: () => new Map(),
        accepted: () => null,
        async loadAccepted() {
          return { kind: "missing" };
        },
      },
      owners: twoPhaseOwnersV1({
        async prepare(facts) {
          return {
            kind: "prepared" as const,
            owners: await executionOwnersFor(facts, { installedChecker }),
          };
        },
        async prepareAccepted(facts, acceptedHead) {
          return {
            kind: "prepared" as const,
            owners: await executionOwnersFor(facts, {
              installedChecker,
              authoredSiteHead: acceptedHead,
            }),
          };
        },
      }),
      solidCatalog: SolidCatalogSurface.open(),
      style: style.provider,
      recovery: unusedRecovery,
    });
    const attempt = await composition.preparer.prepare(
      {
        kind: "project-opening",
        source: t3jProjectSource(),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: openingContext,
      },
      new AbortController().signal,
    );
    if (attempt.outcome.kind !== "prepared") throw new Error(JSON.stringify(attempt.outcome));
    const result = await composition.settlement.settle(attempt.outcome.revision, {
      kind: "not-committed",
      preparedRevisionId: hashCanonicalId("prep3_b3:", E.encode("another-prepared-revision")),
    });

    expect(result).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          code: "KST_AUTHORING_COORDINATION_FAILED",
          repair: {
            id: "report-system-fault",
            params: { component: "project-preparation", step: "settlement" },
          },
        },
      ],
    });
    // The roster-selected context retry precedes style, so only the mismatched
    // settlement discards a frontier.
    expect(style.discardFrontier).toHaveBeenCalledTimes(1);
    await expect(
      composition.settlement.settle(attempt.outcome.revision, {
        kind: "not-committed",
        preparedRevisionId: attempt.outcome.revision.preparedId,
      }),
    ).resolves.toMatchObject({ kind: "absent" });
  }, 30_000);

  test("rejects a structurally compatible substitute for the nominal style project provider", () => {
    const canonical = t3jStyleProvider().provider;
    const structural: ProjectColdStyleProvider = Object.freeze({ ...canonical });
    expect(() =>
      createProjectRevisionPreparer({
        installedChecker: checkerBackendSelector(),
        facts: {
          readCatalogRecords: () => new Map(),
          accepted: () => null,
          async loadAccepted() {
            return { kind: "missing" };
          },
        },
        owners: {
          async prepare() {
            return { kind: "cancelled" };
          },
          async prepareAccepted() {
            return { kind: "cancelled" };
          },
          async emit() {
            return { kind: "cancelled" };
          },
        },
        solidCatalog: SolidCatalogSurface.open(),
        style: structural,
        recovery: unusedRecovery,
      }),
    ).toThrow(/canonical T3S project provider/u);
  });

  test("preserves final public terminal arms and exact work without a partial handoff", async () => {
    const terminal = async (
      owners: ColdPreparationOwnerProviderV1,
      signal = new AbortController().signal,
    ) => {
      const installedChecker = checkerSelectionOwner();
      const openingContext = installedChecker.select(context()).context;
      return createProjectRevisionPreparer({
        installedChecker: installedChecker.backendSelector,
        facts: {
          readCatalogRecords: () => new Map(),
          accepted: () => null,
          async loadAccepted() {
            return { kind: "missing" };
          },
        },
        owners,
        solidCatalog: SolidCatalogSurface.open(),
        style: t3jStyleProvider().provider,
        recovery: unusedRecovery,
      }).preparer.prepare(
        {
          kind: "project-opening",
          source: t3jProjectSource(),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: openingContext,
        },
        signal,
      );
    };
    const diagnostic = Object.freeze({
      code: "KST_INTERNAL_FAULT",
      fault: "system" as const,
      message: "owner held",
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({}) }),
    });
    // Checked emission terminals: the verdict passed and style staged, so each
    // arm abandons the checker candidate and discards style.
    const atEmission = (result: ColdPreparationOwnerAttemptV1): ColdPreparationOwnerProviderV1 => {
      const prepared = (facts: ColdFactSnapshot) =>
        Object.freeze({
          kind: "prepared" as const,
          prepared: Object.freeze({
            facts,
            scope: "complete" as const,
            requestedEcosystemSpecifiers: Object.freeze(["@solidjs/router"]),
            executable: null,
          }),
        });
      return {
        async prepare(facts) {
          return prepared(facts);
        },
        async prepareAccepted(facts) {
          return prepared(facts);
        },
        async emit() {
          return result;
        },
      };
    };
    const [held, stale, cancelled] = await Promise.all([
      terminal(atEmission({ kind: "held", diagnostics: [diagnostic] })),
      terminal(atEmission({ kind: "stale" })),
      terminal(atEmission({ kind: "cancelled" })),
    ]);
    expect(held.outcome).toMatchObject({ kind: "held", diagnostics: [diagnostic] });
    expect(stale.outcome).toEqual({
      kind: "stale",
      repair: { kind: "refresh-project-snapshot" },
    });
    expect(cancelled.outcome).toEqual({ kind: "cancelled" });
    for (const attempt of [held, stale, cancelled]) {
      expect(attempt.work).toMatchObject({
        mode: "cold",
        coldReason: "project-opening",
        tailwindBuilds: 1,
      });
      expect(attempt.work.installedChecker?.checks).toHaveLength(1);
      expect(attempt.work.installedChecker?.settlements).toHaveLength(1);
      expect("revision" in attempt.outcome).toBe(false);
    }

    // Preparation terminals precede the verdict: no check, no style.
    const [preparedHeld, preparedStale, preparedCancelled] = await Promise.all([
      terminal({
        async prepare() {
          return { kind: "held", diagnostics: [diagnostic] };
        },
        async prepareAccepted() {
          return { kind: "held", diagnostics: [diagnostic] };
        },
        async emit() {
          throw new Error("preparation terminal must not emit");
        },
      }),
      terminal({
        async prepare() {
          return { kind: "stale" };
        },
        async prepareAccepted() {
          return { kind: "stale" };
        },
        async emit() {
          throw new Error("preparation terminal must not emit");
        },
      }),
      terminal({
        async prepare() {
          return { kind: "cancelled" };
        },
        async prepareAccepted() {
          return { kind: "cancelled" };
        },
        async emit() {
          throw new Error("preparation terminal must not emit");
        },
      }),
    ]);
    expect(preparedHeld.outcome).toMatchObject({ kind: "held", diagnostics: [diagnostic] });
    expect(preparedStale.outcome).toEqual({
      kind: "stale",
      repair: { kind: "refresh-project-snapshot" },
    });
    expect(preparedCancelled.outcome).toEqual({ kind: "cancelled" });
    for (const attempt of [preparedHeld, preparedStale, preparedCancelled]) {
      expect(attempt.work).toMatchObject({
        mode: "cold",
        coldReason: "project-opening",
        tailwindBuilds: 0,
      });
      expect(attempt.work.installedChecker?.checks ?? []).toHaveLength(0);
      expect("revision" in attempt.outcome).toBe(false);
    }

    const refused = await terminal({
      async prepare() {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          "App: unknown future callback argument used for member authority extraction",
        );
      },
      async prepareAccepted() {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          "App: unknown future callback argument used for member authority extraction",
        );
      },
      async emit() {
        throw new Error("preparation refusal must not emit");
      },
    });
    expect(refused.outcome).toMatchObject({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_UNSUPPORTED_SOURCE_FORM",
          fault: "user",
          message: expect.stringContaining(
            "unknown future callback argument used for member authority extraction",
          ),
          repair: { id: "fix-parse-error", params: {} },
        }),
      ],
    });
    expect("revision" in refused.outcome).toBe(false);

    const unknown = await terminal({
      async prepare() {
        throw new TypeError("wal append may have crossed its durability point");
      },
      async prepareAccepted() {
        throw new TypeError("wal append may have crossed its durability point");
      },
      async emit() {
        throw new Error("preparation hold must not emit");
      },
    });
    expect(unknown.outcome).toMatchObject({
      kind: "held",
      diagnostics: [
        expect.objectContaining({
          code: "KST_AUTHORING_COORDINATION_FAILED",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: { component: "project-preparation", step: "owner-preparation" },
          },
        }),
      ],
    });

    // A native tool failing while the owners emit is that step's fault, not a history input's.
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const failure = new Error("Unsupported platform: linux wasm LE");
      const emission = await terminal({
        ...atEmission({ kind: "stale" }),
        async emit() {
          throw failure;
        },
      });
      expect(emission.outcome).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_AUTHORING_COORDINATION_FAILED",
            fault: "system",
            message: failure.message,
            repair: {
              id: "report-system-fault",
              params: { component: "project-preparation", step: "owner-emission" },
            },
          },
        ],
      });
      expect(write).toHaveBeenCalledWith(`preparation-fault: owner-emission: ${failure.stack}\n`);
    } finally {
      write.mockRestore();
    }
  }, 30_000);

  test("maps malformed request and recovery refusal plus pre-start recovery cancellation", async () => {
    const composition = createProjectRevisionPreparer({
      installedChecker: checkerBackendSelector(),
      facts: {
        readCatalogRecords: () => new Map(),
        accepted: () => null,
        async loadAccepted() {
          return { kind: "missing" };
        },
      },
      owners: {
        async prepare() {
          return { kind: "cancelled" };
        },
        async prepareAccepted() {
          return { kind: "cancelled" };
        },
        async emit() {
          return { kind: "cancelled" };
        },
      },
      solidCatalog: SolidCatalogSurface.open(),
      style: t3jStyleProvider().provider,
      recovery: unusedRecovery,
    });
    const refused = await composition.preparer.prepare(
      {
        kind: "project-opening",
        source: { revision: 2 },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      } as never,
      new AbortController().signal,
    );
    expect(refused.outcome.kind).toBe("refused");
    expect(refused.work).toMatchObject({
      mode: "cold",
      coldReason: "project-opening",
    });

    const malformedBasis = { kind: "accepted-revision" } as never;
    const refusedRecovery = await composition.preparer.recover(
      malformedBasis,
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(refusedRecovery.outcome.kind).toBe("refused");
    const controller = new AbortController();
    controller.abort("cancel before recovery");
    const cancelledRecovery = await composition.preparer.recover(
      malformedBasis,
      "derivation-context-changed",
      controller.signal,
    );
    expect(cancelledRecovery).toMatchObject({
      outcome: { kind: "cancelled" },
      work: {
        mode: "cold",
        coldReason: "derivation-context-changed",
        parsedSourceUnits: 0,
      },
    });
  });
});
