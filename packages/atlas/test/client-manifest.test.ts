import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  RevisionManifestError,
  admitPatchManifest,
  asReleaseImageId,
  emptyRuntimeSignalPlanV1,
  mintAuthoredImportTableId,
  clientContentPathForm,
  clientDataUrl,
  clientModuleUrl,
  isClientModuleUrlOf,
  releaseModuleUrl,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  tryAdmitPatchManifest,
  validatePatchManifest,
  validateRevisionManifest,
  evaluatedLibraryOf,
  ecosystemLibraryIdsHeader,
  libraryBindingFromBytes,
  libraryLinkExports,
  libraryLinkLine,
  libraryLinkRootUrls,
  libraryReloadRequired,
  withEvaluatedLibrary,
  type PatchManifest,
  type AuthoredImportTableId,
  type RevisionManifest,
} from "../src";

const B3_A = `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const B3_B = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const B3_C = `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const B3_1 = `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const B3_2 = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const SLOT = "app/main.tsx#TaskList";

const sourceTarget = certifiedSourceTargetV1({
  revision: 1,
  head: {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 1,
    projectId: `npr2_b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  },
  acceptedRevisionId: `apr2_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  acceptedTransitionId: `apt3_b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  rosterId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});

function applicationPlan() {
  return currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId: asReleaseImageId(B3_2),
    predecessorImageId: asReleaseImageId(B3_1),
    bindings: [],
    renames: [],
    disposals: [],
  });
}

function signalPlan() {
  return emptyRuntimeSignalPlanV1(sourceTarget, asReleaseImageId(B3_2), asReleaseImageId(B3_1));
}

function patchManifest(over: Partial<PatchManifest> = {}): PatchManifest {
  return {
    imageId: asReleaseImageId(B3_2),
    projectId: sourceTarget.head.projectId,
    compilerExecutionId: over.imageId ?? B3_2,
    library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
    cold: { url: clientModuleUrl(B3_B), hash: B3_B },
    entry: SLOT,
    ecosystemTouched: [],
    predecessorImageId: asReleaseImageId(B3_1),
    deltas: [{ slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C }],
    removed: [],
    sourceTarget,
    applicationPlan: applicationPlan(),
    signalPlan: signalPlan(),
    ...over,
  };
}

function hostileManifest(): RevisionManifest {
  // Its prototype read throws, and what it throws cannot be inspected safely:
  // reading the thrown value's own prototype throws again.
  const defeatsInstanceof = new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error("escaped-instanceof");
      },
    },
  );
  return new Proxy(patchManifest() as object, {
    getPrototypeOf() {
      throw defeatsInstanceof;
    },
  }) as RevisionManifest;
}

describe("patch manifest object admission", () => {
  it("admits a client-owned root's record routes and refuses malformed ones", () => {
    const routes = [
      { collection: "people", path: "/people/:id" },
      { collection: "orgs", path: "/orgs/:id/about" },
      { collection: "people", path: "/staff/:id" },
      { collection: "recipes", path: "/recipes/:slug" },
    ];
    expect(admitPatchManifest({ ...patchManifest(), recordRoutes: routes }).recordRoutes).toEqual(
      routes,
    );
    expect(admitPatchManifest(patchManifest())).not.toHaveProperty("recordRoutes");
    for (const recordRoutes of [
      [],
      [
        { collection: "people", path: "/people/:id" },
        { collection: "people", path: "/people/:id" },
      ],
      [{ collection: "people", path: "/people" }],
      [{ collection: "people", path: "/orgs/:org/:id" }],
      [{ collection: "people", path: "/people/:id?" }],
      [{ collection: "people", path: "/people/*rest" }],
      [{ collection: "people", path: "people/:id" }],
      [{ collection: "", path: "/people/:id" }],
      [{ collection: "people", path: "/people/:id", title: "x" }],
    ]) {
      expect(() => admitPatchManifest({ ...patchManifest(), recordRoutes })).toThrow(
        RevisionManifestError,
      );
    }
  });

  it("admits a client-owned root's server identities and refuses malformed ones", () => {
    const mapping = {
      revision: 1,
      mappingSiteId: "mapping:save",
      actionSiteId: "site:save",
      actionProjectionId: "action:save",
      operationServerReferenceId: "ref:save",
      querySiteId: "use:tasks",
      queryServerReferenceId: "ref:tasks",
      queryArguments: [],
      predictions: [{ op: "remove", key: { kind: "argument", index: 0, path: [] } }],
      view: { kind: "list", key: "id" },
    };
    const read = {
      queryUseSiteId: "use:tasks",
      queryId: "query:tasks",
      queryVersion: "tasks.v2",
      settlement: "active-key",
    };
    const query = {
      queryId: "query:tasks",
      queryVersion: "tasks.v2",
      sourceServerReferenceId: "ref:tasks",
      routerKey: "tasks",
      declarationId: "decl:tasks",
    };
    const serverIdentities = {
      revision: 2,
      callables: [
        { callableKey: "key:save", serverReferenceId: "ref:save" },
        { callableKey: "key:tasks", serverReferenceId: "ref:tasks" },
      ],
      actions: [
        {
          actionProjectionId: "action:save",
          declarationSiteId: "site:save",
          serverReferenceId: "ref:save",
        },
      ],
      queries: [query],
      routes: [
        { leafRouteId: "route:tasks", reads: [read] },
        { leafRouteId: "route:about", reads: [] },
      ],
      optimisticMappings: [mapping],
    };
    const admitted = admitPatchManifest({ ...patchManifest(), serverIdentities });
    expect(admitted.serverIdentities).toEqual(serverIdentities);
    expect(Object.isFrozen(admitted.serverIdentities!.routes[0]!.reads[0])).toBe(true);
    expect(admitPatchManifest(patchManifest())).not.toHaveProperty("serverIdentities");
    for (const malformed of [
      { ...serverIdentities, revision: 1 },
      {
        ...serverIdentities,
        callables: [...serverIdentities.callables, ...serverIdentities.callables],
      },
      { ...serverIdentities, queries: [query, query] },
      // Every action and query reference is a callable's, and a reference has one callable.
      { ...serverIdentities, queries: [{ ...query, sourceServerReferenceId: "ref:other" }] },
      {
        ...serverIdentities,
        actions: [{ ...serverIdentities.actions[0]!, serverReferenceId: "ref:other" }],
      },
      {
        ...serverIdentities,
        callables: [
          ...serverIdentities.callables,
          { callableKey: "key:alias", serverReferenceId: "ref:save" },
        ],
      },
      { ...serverIdentities, queries: [{ ...query, queryVersion: "" }] },
      {
        ...serverIdentities,
        actions: [{ ...serverIdentities.actions[0]!, declarationSiteId: undefined }],
      },
      { ...serverIdentities, extra: true },
      {
        ...serverIdentities,
        actions: [...serverIdentities.actions, ...serverIdentities.actions],
      },
      {
        ...serverIdentities,
        routes: [{ leafRouteId: "route:tasks", reads: [read, read] }],
      },
      {
        ...serverIdentities,
        routes: [
          { leafRouteId: "route:tasks", reads: [{ ...read, settlement: "ordinary-revalidation" }] },
        ],
      },
      {
        ...serverIdentities,
        routes: [{ leafRouteId: "route:tasks", reads: [{ ...read, queryVersion: "" }] }],
      },
      // A mapping names its action's exact server reference.
      {
        ...serverIdentities,
        optimisticMappings: [{ ...mapping, operationServerReferenceId: "ref:other" }],
      },
    ]) {
      expect(() => admitPatchManifest({ ...patchManifest(), serverIdentities: malformed })).toThrow(
        RevisionManifestError,
      );
    }
  });

  it("admits a client-owned root's list routes, full paths without parameters, and refuses malformed ones", () => {
    const routes = [
      { collection: "people", path: "/people" },
      { collection: "orgs", path: "/directory/orgs" },
      { collection: "people", path: "/staff" },
    ];
    expect(admitPatchManifest({ ...patchManifest(), listRoutes: routes }).listRoutes).toEqual(
      routes,
    );
    expect(admitPatchManifest(patchManifest())).not.toHaveProperty("listRoutes");
    for (const listRoutes of [
      [],
      [
        { collection: "people", path: "/people" },
        { collection: "people", path: "/people" },
      ],
      [{ collection: "people", path: "/people/:id" }],
      [{ collection: "people", path: "/people/*rest" }],
      [{ collection: "people", path: "people" }],
      [{ collection: "", path: "/people" }],
      [{ collection: "people", path: "/people", title: "x" }],
    ]) {
      expect(() => admitPatchManifest({ ...patchManifest(), listRoutes })).toThrow(
        RevisionManifestError,
      );
    }
  });

  it("admits class scopes that name delta slots in order and refuses any other list", () => {
    const scope = "app/main.tsx#<module-scope>";
    const deltas = [
      { slot: scope, url: clientModuleUrl(B3_A), hash: B3_A },
      { slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C },
    ];
    expect(admitPatchManifest(patchManifest({ deltas, classScopes: [scope] })).classScopes).toEqual(
      [scope],
    );
    expect(admitPatchManifest(patchManifest())).not.toHaveProperty("classScopes");
    for (const classScopes of [[], [""], ["app/other.tsx#<module-scope>"], [SLOT, scope]]) {
      expect(() => admitPatchManifest(patchManifest({ deltas, classScopes }))).toThrow(
        RevisionManifestError,
      );
    }
  });

  it("requires an owned canonical compiler execution identity on certified delivery", () => {
    const missing: Record<string, unknown> = { ...patchManifest() };
    delete missing.compilerExecutionId;
    expect(() => admitPatchManifest(missing)).toThrow(/compilerExecutionId is required/);
    expect(() => admitPatchManifest({ ...patchManifest(), compilerExecutionId: "" })).toThrow(
      /compilerExecutionId must be a canonical b3 digest/,
    );
    expect(admitPatchManifest(patchManifest()).compilerExecutionId).toBe(B3_2);
  });
  it("admits and owns a well-formed patch manifest object", () => {
    const admitted = admitPatchManifest(patchManifest());
    expect(admitted.predecessorImageId).toBe(B3_1);
    expect(admitted.deltas).toEqual([{ slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C }]);
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.isFrozen(admitted.deltas)).toBe(true);
    expect(Object.isFrozen(admitted.applicationPlan)).toBe(true);
  });

  it("rejects malformed object shapes with RevisionManifestError, never TypeError", () => {
    const malformed: unknown[] = [
      null,
      {},
      { ...patchManifest(), predecessorImageId: "not-an-image" },
      { ...patchManifest(), retryOfImageId: "not-an-image" },
      { ...patchManifest(), deltas: {} },
      { ...patchManifest(), deltas: [{ slot: SLOT, url: clientModuleUrl(B3_C) }] },
      { ...patchManifest(), removed: [1] },
      { ...patchManifest(), cells: { renames: [], decisions: [] } },
      { ...patchManifest(), extra: true },
    ];
    for (const value of malformed) {
      let caught: unknown;
      try {
        admitPatchManifest(value);
      } catch (error) {
        caught = error;
      }
      expect(caught, JSON.stringify(value)).toBeInstanceOf(RevisionManifestError);
      expect(caught, JSON.stringify(value)).not.toBeInstanceOf(TypeError);
    }
  });

  it("refuses a leftover cells field as an extra key", () => {
    expect(() =>
      admitPatchManifest({
        ...patchManifest(),
        cells: { renames: [], decisions: [] },
      }),
    ).toThrow(new RevisionManifestError("patch manifest.cells is an extra key"));
  });

  it("retains the inherited seven-field revision contract", () => {
    const patch = patchManifest();
    expect(validateRevisionManifest(patch)).toEqual([]);
    expect(validatePatchManifest(patch)).toEqual([]);

    const inheritedIssue = patchManifest({ library: [] });
    expect(validatePatchManifest(inheritedIssue)[0]).toBe("library is empty");
  });

  it("returns undefined for patch fields that are present but malformed", () => {
    const valid = patchManifest();
    const malformed = [
      { ...valid, predecessorImageId: 1 },
      { ...valid, deltas: null },
      { ...valid, removed: "slot" },
    ] as unknown as RevisionManifest[];

    for (const candidate of malformed) {
      expect(tryAdmitPatchManifest(candidate)).toBeUndefined();
    }
  });

  it("returns undefined for an inherited malformed optional field", () => {
    const candidate = Object.assign(
      Object.create({ retryOfImageId: 1 }) as object,
      patchManifest(),
    ) as RevisionManifest;

    expect(Object.hasOwn(candidate, "retryOfImageId")).toBe(false);
    expect(tryAdmitPatchManifest(candidate)).toBeUndefined();
  });

  it("returns undefined for a non-enumerable own malformed optional field", () => {
    const candidate = patchManifest();
    Object.defineProperty(candidate, "retryOfImageId", {
      value: 1,
      enumerable: false,
    });

    expect(tryAdmitPatchManifest(candidate)).toBeUndefined();
  });

  it("returns undefined when deltas shadows Array.prototype.every", () => {
    const deltas = [...patchManifest().deltas];
    Object.defineProperty(deltas, "every", {
      value: () => true,
      enumerable: true,
    });
    const candidate = patchManifest({ deltas });

    expect(tryAdmitPatchManifest(candidate)).toBeUndefined();
  });

  it("returns a distinct frozen plain manifest for well-formed input", () => {
    const candidate = patchManifest();
    const admitted = tryAdmitPatchManifest(candidate);

    expect(admitted).toBeDefined();
    expect(admitted).not.toBe(candidate);
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.getPrototypeOf(admitted)).toBe(Object.prototype);
  });

  it("returns undefined when the input's own walk throws a value that defeats instanceof", () => {
    // A thrown value is as untrusted as the object that threw it: `instanceof`
    // walks the value's prototype chain, so a throwing `getPrototypeOf` trap turns
    // the catch block itself into an escape hatch.
    const candidate = hostileManifest();
    let admitted: PatchManifest | undefined;

    expect(() => {
      admitted = tryAdmitPatchManifest(candidate);
    }).not.toThrow();
    expect(admitted).toBeUndefined();
  });

  it("throws RevisionManifestError, never a bare error, for that same input", () => {
    expect(() => admitPatchManifest(hostileManifest())).toThrow(RevisionManifestError);
  });

  it("refuses a patch manifest that still carries the retired executor key", () => {
    // `executor` left REVISION_KEYS, so the object wire refuses a pre-cutover frame
    // through `exactKeys` rather than admitting it with the discriminator silently ignored.
    const withExecutor = { ...patchManifest(), executor: "solid" };
    expect(() => admitPatchManifest(withExecutor)).toThrow(RevisionManifestError);
    expect(() => admitPatchManifest(withExecutor)).toThrow(
      new RevisionManifestError("patch manifest.executor is an extra key"),
    );
  });

  it("returns undefined for an executor-bearing manifest on the non-throwing door", () => {
    const withExecutor = { ...patchManifest(), executor: "solid" } as unknown as RevisionManifest;
    expect(tryAdmitPatchManifest(withExecutor)).toBeUndefined();
  });

  it("returns undefined without throwing for a plain revision manifest", () => {
    const patch = patchManifest();
    const revision: RevisionManifest = {
      imageId: patch.imageId,
      projectId: patch.projectId,
      library: patch.library,
      cold: patch.cold,
      entry: patch.entry,
      ecosystemTouched: patch.ecosystemTouched,
    };
    let admitted: PatchManifest | undefined;

    expect(() => {
      admitted = tryAdmitPatchManifest(revision);
    }).not.toThrow();
    expect(admitted).toBeUndefined();
  });
});

describe("patch manifest reason list", () => {
  it("reports a slot present in both deltas and removed", () => {
    expect(validatePatchManifest(patchManifest({ removed: [SLOT] }))).toContain(
      `removed slot also appears in deltas: ${SLOT}`,
    );
  });

  it("reports retryOf when it names another delta hash", () => {
    const secondSlot = `${SLOT}#Row`;
    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [
            { slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C },
            { slot: secondSlot, url: clientModuleUrl(B3_A), hash: B3_A, retryOf: B3_C },
          ],
        }),
      ),
    ).toContain(`delta retryOf names a delta hash: ${B3_C}`);
  });

  it("reports deltas on a cold manifest with no predecessor", () => {
    expect(validatePatchManifest(patchManifest({ predecessorImageId: null }))).toContain(
      "patch with null predecessorImageId has deltas",
    );
  });

  it("reports a delta URL that does not match its content hash", () => {
    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [{ slot: SLOT, url: clientModuleUrl(B3_A), hash: B3_C }],
        }),
      ),
    ).toContain(`delta url does not match hash: ${SLOT}`);
  });

  it("reports delta hashes, URLs, and retry hashes outside the content grammar", () => {
    const invalidHash = "../../admin";
    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [{ slot: SLOT, url: clientModuleUrl(invalidHash), hash: invalidHash }],
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        "deltas[0].hash is not b3:<64 hex>",
        "deltas[0].url is not a same-origin /m/b3-<hex>.js path",
      ]),
    );

    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [
            { slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C, retryOf: "not-a-b3-hash" },
          ],
        }),
      ),
    ).toContain("deltas[0].retryOf is not b3:<64 hex>");
  });

  it("ignores retryOf values that are not own delta properties", () => {
    const inheritedInvalidRetry = Object.assign(
      Object.create({ retryOf: "not-a-b3-hash" }) as object,
      { slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C },
    ) as PatchManifest["deltas"][number];
    const secondSlot = `${SLOT}#Row`;
    const inheritedDeltaRetry = Object.assign(Object.create({ retryOf: B3_C }) as object, {
      slot: secondSlot,
      url: clientModuleUrl(B3_A),
      hash: B3_A,
    }) as PatchManifest["deltas"][number];

    expect(Object.hasOwn(inheritedInvalidRetry, "retryOf")).toBe(false);
    expect(Object.hasOwn(inheritedDeltaRetry, "retryOf")).toBe(false);
    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [inheritedInvalidRetry, inheritedDeltaRetry],
        }),
      ),
    ).toEqual([]);
  });

  it("reports duplicate delta slots even when their hashes differ", () => {
    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [
            { slot: SLOT, url: clientModuleUrl(B3_C), hash: B3_C },
            { slot: SLOT, url: clientModuleUrl(B3_A), hash: B3_A },
          ],
        }),
      ),
    ).toContain(`duplicate delta slot: ${SLOT}`);
  });

  it("reports a malformed application plan through the same coded door", () => {
    expect(() => admitPatchManifest({ ...patchManifest(), applicationPlan: undefined })).toThrow(
      RevisionManifestError,
    );
    const withoutPlan = { ...patchManifest() } as Record<string, unknown>;
    delete withoutPlan.applicationPlan;
    expect(() => admitPatchManifest(withoutPlan)).toThrow(
      new RevisionManifestError("patch manifest.applicationPlan is required"),
    );
  });

  it("reports a malformed signal plan through the same coded door", () => {
    expect(() => admitPatchManifest({ ...patchManifest(), signalPlan: undefined })).toThrow(
      RevisionManifestError,
    );
    const withoutPlan = { ...patchManifest() } as Record<string, unknown>;
    delete withoutPlan.signalPlan;
    expect(() => admitPatchManifest(withoutPlan)).toThrow(
      new RevisionManifestError("patch manifest.signalPlan is required"),
    );
  });

  it("reports a signal plan predecessor mismatch on a patch manifest", () => {
    const mismatched = patchManifest({
      signalPlan: emptyRuntimeSignalPlanV1(
        sourceTarget,
        asReleaseImageId(B3_2),
        asReleaseImageId(B3_2),
      ),
    });
    expect(validatePatchManifest(mismatched)).toContain(
      "signalPlan.predecessorImageId does not match patch predecessorImageId",
    );
  });
});

function revisionManifest(): RevisionManifest {
  return {
    imageId: asReleaseImageId(B3_2),
    projectId: "todo",
    library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
    cold: { url: clientModuleUrl(B3_B), hash: B3_B },
    entry: SLOT,
    ecosystemTouched: [],
  };
}

function fullRevisionManifest(): RevisionManifest {
  return {
    ...revisionManifest(),
    projectId: sourceTarget.head.projectId,
    compilerExecutionId: B3_2,
    sourceTarget,
    applicationPlan: applicationPlan(),
    signalPlan: signalPlan(),
  };
}

describe("revision manifest validation", () => {
  it("requires compiler execution identity on certified revisions", () => {
    const certified = fullRevisionManifest();
    const missing = { ...certified, compilerExecutionId: undefined };
    expect(validateRevisionManifest(missing)).toContain(
      "certified revision requires compilerExecutionId",
    );
  });

  it("validates a manifest carrying certified delivery facts", () => {
    const manifest = fullRevisionManifest();
    expect(validateRevisionManifest(manifest)).toEqual([]);
  });

  it("requires sourceTarget, applicationPlan and signalPlan to be present together", () => {
    const withoutSignalPlan = { ...fullRevisionManifest() } as Record<string, unknown>;
    delete withoutSignalPlan.signalPlan;
    expect(validateRevisionManifest(withoutSignalPlan as unknown as RevisionManifest)).toContain(
      "revision sourceTarget, applicationPlan, and signalPlan must be present together",
    );

    const onlySignalPlan: RevisionManifest = { ...revisionManifest(), signalPlan: signalPlan() };
    expect(validateRevisionManifest(onlySignalPlan)).toContain(
      "revision sourceTarget, applicationPlan, and signalPlan must be present together",
    );
  });

  it("reports a signal plan source target mismatch", () => {
    const otherSourceTarget = certifiedSourceTargetV1({
      ...sourceTarget,
      rosterId: `b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const manifest: RevisionManifest = {
      ...fullRevisionManifest(),
      signalPlan: emptyRuntimeSignalPlanV1(
        otherSourceTarget,
        asReleaseImageId(B3_2),
        asReleaseImageId(B3_1),
      ),
    };
    expect(validateRevisionManifest(manifest)).toContain(
      "signalPlan.sourceTarget does not match revision sourceTarget",
    );
  });

  it("reports a signal plan image id mismatch", () => {
    const manifest: RevisionManifest = {
      ...fullRevisionManifest(),
      signalPlan: emptyRuntimeSignalPlanV1(
        sourceTarget,
        asReleaseImageId(B3_1),
        asReleaseImageId(B3_1),
      ),
    };
    expect(validateRevisionManifest(manifest)).toContain(
      "signalPlan.imageId does not match revision imageId",
    );
  });

  it("admits the authenticated dynamic-import carrier without inventing another identity", () => {
    const remote = { url: clientModuleUrl(B3_C), hash: B3_C };
    const manifest: RevisionManifest = {
      ...revisionManifest(),
      library: [...revisionManifest().library, remote],
      authoredImportTables: [
        {
          tableId: "pending" as AuthoredImportTableId,
          compilerProjectId: ".",
          importer: "app/main.tsx",
          importerIdentity: B3_A,
          entries: [
            {
              authoredSpecifier: "./lazy",
              target: { kind: "project-namespace", namespaceId: "ns:lazy" },
            },
            {
              authoredSpecifier: "https://example.test/remote.js",
              target: { kind: "module", ref: { ...remote, kind: "authored-dynamic" } },
            },
          ],
        },
      ],
      projectNamespaces: [
        {
          namespaceId: "ns:lazy",
          path: "app/lazy.tsx",
          exports: [{ authored: "default", emitted: "default" }],
        },
      ],
    };
    (manifest.authoredImportTables![0]! as { tableId: AuthoredImportTableId }).tableId =
      mintAuthoredImportTableId(manifest.authoredImportTables![0]!);

    expect(validateRevisionManifest(manifest)).toEqual([]);
    const certified = patchManifest({
      authoredImportTables: manifest.authoredImportTables,
      projectNamespaces: manifest.projectNamespaces,
    });
    // One admission normalizes each plan once and mints each import table id once.
    const spans = new Map<string, number>();
    const host = globalThis as { __karstWorkSinkV1?: unknown };
    host.__karstWorkSinkV1 = {
      count() {},
      mark() {},
      span(name: string) {
        spans.set(name, (spans.get(name) ?? 0) + 1);
      },
    };
    let admitted: PatchManifest;
    try {
      admitted = admitPatchManifest(certified);
    } finally {
      delete host.__karstWorkSinkV1;
    }
    expect(spans.get("program.mint-authored-import-table-id")).toBe(1);
    expect(spans.get("program.normalize-signal-plan")).toBe(1);
    expect(spans.get("program.normalize-application-plan")).toBe(1);
    expect(spans.get("program.validate-revision-manifest")).toBeUndefined();
    expect(admitted.authoredImportTables![0]!.compilerProjectId).toBe(".");
    expect(Object.isFrozen(admitted.authoredImportTables![0])).toBe(true);
    expect(validateRevisionManifest({ ...manifest, projectId: "next-revision" })).toEqual([]);
    expect(() => admitPatchManifest({ ...certified, projectId: "wrong-revision" })).toThrow(
      /sourceTarget project does not match revision projectId/,
    );
  });

  it.each([
    [
      "compiler project",
      (value: any) => {
        value.authoredImportTables[0].compilerProjectId = "other";
      },
    ],
    [
      "importer",
      (value: any) => {
        value.authoredImportTables[0].importer = "app/other.tsx";
      },
    ],
    [
      "importer identity",
      (value: any) => {
        value.authoredImportTables[0].importerIdentity = B3_B;
      },
    ],
    [
      "authored specifier",
      (value: any) => {
        value.authoredImportTables[0].entries[0].authoredSpecifier = "./other";
      },
    ],
    [
      "namespace identity",
      (value: any) => {
        value.authoredImportTables[0].entries[0].target.namespaceId = "ns:other";
      },
    ],
    [
      "module URL",
      (value: any) => {
        value.authoredImportTables[0].entries[1].target.ref.url = clientModuleUrl(B3_B);
      },
    ],
    [
      "module hash",
      (value: any) => {
        value.authoredImportTables[0].entries[1].target.ref.hash = B3_B;
      },
    ],
  ] as const)(
    "object admission recomputes table identity and refuses mutated %s",
    (_label, mutate) => {
      const remote = { url: clientModuleUrl(B3_C), hash: B3_C };
      const table = {
        tableId: "pending" as AuthoredImportTableId,
        compilerProjectId: ".",
        importer: "app/main.tsx",
        importerIdentity: B3_A,
        entries: [
          {
            authoredSpecifier: "./lazy",
            target: { kind: "project-namespace" as const, namespaceId: "ns:lazy" },
          },
          {
            authoredSpecifier: "https://example.test/remote.js",
            target: {
              kind: "module" as const,
              ref: { ...remote, kind: "authored-dynamic" as const },
            },
          },
        ],
      };
      table.tableId = mintAuthoredImportTableId(table);
      const value: any = patchManifest({
        authoredImportTables: [table],
        projectNamespaces: [
          {
            namespaceId: "ns:lazy",
            path: "app/lazy.tsx",
            exports: [{ authored: "default", emitted: "default" }],
          },
        ],
      });
      mutate(value);
      expect(validateRevisionManifest(value)).toContain(
        "authoredImportTables[0].tableId does not match authenticated contents",
      );
      expect(() => admitPatchManifest(value)).toThrow(/authenticated contents/);
    },
  );
});

describe("client content URLs", () => {
  it("spells data files like modules, with .json", () => {
    expect(clientDataUrl(B3_A)).toBe(clientModuleUrl(B3_A).replace(/\.js$/, ".json"));
    expect(clientDataUrl("b3:dead:beef")).toBe("/m/b3-dead-beef.json");
  });

  it("recognizes module and data forms as distinct and nothing else", () => {
    expect(clientContentPathForm(clientModuleUrl(B3_A))).toBe("module");
    expect(clientContentPathForm(releaseModuleUrl(B3_A))).toBe("module");
    expect(clientContentPathForm(clientDataUrl(B3_A))).toBe("data");
    for (const path of [
      `/m/r/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.json`,
      `/m/r/r/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.jsx`,
      `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.json.js`,
      `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}.json`,
      `m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.json`,
      "",
    ]) {
      expect(clientContentPathForm(path)).toBeNull();
    }
  });

  it("admits a module ref at its project or release URL and no other", () => {
    expect(isClientModuleUrlOf(releaseModuleUrl(B3_A), B3_A)).toBe(true);
    expect(isClientModuleUrlOf(clientModuleUrl(B3_A), B3_A)).toBe(true);
    expect(isClientModuleUrlOf(releaseModuleUrl(B3_B), B3_A)).toBe(false);
    const library = (url: string) => ({ ...revisionManifest(), library: [{ url, hash: B3_A }] });
    expect(validateRevisionManifest(library(releaseModuleUrl(B3_A)))).toEqual([]);
    expect(validateRevisionManifest(library(releaseModuleUrl(B3_B)))).toContain(
      "library[0].url does not match library[0].hash",
    );
    expect(validateRevisionManifest(library(clientModuleUrl(B3_A)))).toEqual([]);
    // Cold and delta modules are always project-built.
    expect(
      validateRevisionManifest({
        ...revisionManifest(),
        cold: { url: releaseModuleUrl(B3_A), hash: B3_A },
      }),
    ).toContain("cold.url is not a same-origin /m/b3-<hex>.js path");
    expect(
      validatePatchManifest(
        patchManifest({ deltas: [{ slot: SLOT, url: releaseModuleUrl(B3_C), hash: B3_C }] }),
      ),
    ).toContain("deltas[0].url is not a same-origin /m/b3-<hex>.js path");
  });

  it("keeps manifest module refs .js only", () => {
    expect(
      validatePatchManifest(
        patchManifest({
          deltas: [{ slot: SLOT, url: clientDataUrl(B3_C), hash: B3_C }],
        }),
      ),
    ).toContain("deltas[0].url is not a same-origin /m/b3-<hex>.js path");
  });
});

describe("interpreted NF record", () => {
  const record = { url: clientDataUrl(B3_C), hash: B3_C };

  it("admits the object wire with and without the record", () => {
    expect(admitPatchManifest(patchManifest()).interpreted).toBeUndefined();
    const admitted = admitPatchManifest(patchManifest({ interpreted: { record } }));
    expect(admitted.interpreted).toEqual({ record });
    expect(Object.isFrozen(admitted.interpreted)).toBe(true);
    expect(() =>
      admitPatchManifest({ ...patchManifest(), interpreted: { record, extra: 1 } }),
    ).toThrow(RevisionManifestError);
  });

  it("refuses a record whose url is not the data form of its hash", () => {
    const issues = (r: { url: string; hash: string }) =>
      validateRevisionManifest({ ...revisionManifest(), interpreted: { record: r } });
    expect(issues({ url: clientDataUrl(B3_A), hash: B3_C })).toContain(
      "interpreted.record.url does not match interpreted.record.hash",
    );
    expect(issues({ url: clientModuleUrl(B3_C), hash: B3_C })).toContain(
      "interpreted.record.url is not a same-origin /m/b3-<hex>.json path",
    );
    expect(issues({ url: clientDataUrl(B3_C), hash: "nope" })).toContain(
      "interpreted.record.hash is not b3:<64 hex>",
    );
    expect(() =>
      admitPatchManifest(
        patchManifest({
          interpreted: { record: { url: clientDataUrl(B3_A), hash: B3_C } },
        }),
      ),
    ).toThrow(/interpreted\.record\.url does not match/);
  });
});

describe("runtime tracking", () => {
  it("is absent when on and admitted only as false", () => {
    expect(admitPatchManifest(patchManifest()).runtimeTracking).toBeUndefined();
    expect(admitPatchManifest(patchManifest({ runtimeTracking: false })).runtimeTracking).toBe(
      false,
    );
    for (const runtimeTracking of [true, null, "false", 0]) {
      expect(() => admitPatchManifest({ ...patchManifest(), runtimeTracking })).toThrow(
        RevisionManifestError,
      );
    }
  });
});

describe("reactive journal", () => {
  it("is absent when off and admitted only as true", () => {
    expect(admitPatchManifest(patchManifest()).reactiveJournal).toBeUndefined();
    expect(admitPatchManifest(patchManifest({ reactiveJournal: true })).reactiveJournal).toBe(true);
    for (const reactiveJournal of [false, null, "true", 1]) {
      expect(() => admitPatchManifest({ ...patchManifest(), reactiveJournal })).toThrow(
        RevisionManifestError,
      );
    }
  });
});

describe("library binding", () => {
  const partition = B3_A as `b3:${string}`;
  const extension = B3_C as `b3:${string}`;

  it("admits library bindings with and without an extension", () => {
    for (const libraryBinding of [{ partition }, { partition, extension }]) {
      expect(admitPatchManifest(patchManifest({ libraryBinding })).libraryBinding).toEqual(
        libraryBinding,
      );
    }
    expect(admitPatchManifest(patchManifest()).libraryBinding).toBeUndefined();
    expect(() =>
      admitPatchManifest({ ...patchManifest(), libraryBinding: { partition: "nope" } }),
    ).toThrow(RevisionManifestError);
  });

  it("is read from a link module's second line", () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    expect(
      libraryBindingFromBytes(
        bytes(`header\n${libraryLinkLine({ partition, extension })}export {};\n`),
      ),
    ).toEqual({ partition, extension });
    expect(libraryBindingFromBytes(bytes("header\nexport {};\n"))).toBeUndefined();
  });

  it("maps each linked specifier to its root in the link's sorted order", () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    // Integer-like keys list first in `Object.keys`; the link sorts "10" before "9".
    const link = bytes(
      ecosystemLibraryIdsHeader({ "9": partition, "10": partition, b: partition }) +
        libraryLinkLine({ partition }) +
        'import "/m/registration.js";\n' +
        libraryLinkExports(["/m/ten.js", "/m/nine.js", "/m/b.js"]),
    );
    expect([...libraryLinkRootUrls(link)!]).toEqual([
      ["10", "/m/ten.js"],
      ["9", "/m/nine.js"],
      ["b", "/m/b.js"],
    ]);
    expect(libraryLinkRootUrls(bytes("header\nexport {};\n"))).toBeUndefined();
  });

  it("reloads only when a loaded base, partition or extension would get a second instance", () => {
    const ref = (hash: string) => ({ url: clientModuleUrl(hash), hash });
    const base = ref(B3_A);
    const link = (
      hash: string,
      binding?: { partition: `b3:${string}`; extension?: `b3:${string}` },
    ) =>
      evaluatedLibraryOf({
        library: [base, ref(hash)],
        ...(binding === undefined ? {} : { libraryBinding: binding }),
      });
    const booted = link(B3_B, { partition });
    // Another roster of the same partition, and a first extension, install in place.
    expect(libraryReloadRequired(booted, link(B3_C, { partition }))).toBe(false);
    expect(libraryReloadRequired(booted, link(B3_C, { partition, extension }))).toBe(false);
    expect(libraryReloadRequired(booted, evaluatedLibraryOf({ library: [base] }))).toBe(false);
    // Another partition, extension or base does not.
    expect(libraryReloadRequired(booted, link(B3_C, { partition: B3_C as `b3:${string}` }))).toBe(
      true,
    );
    const extended = withEvaluatedLibrary(booted, link(B3_C, { partition, extension }));
    expect(
      libraryReloadRequired(extended, link(B3_C, { partition, extension: B3_B as `b3:${string}` })),
    ).toBe(true);
    expect(libraryReloadRequired(booted, evaluatedLibraryOf({ library: [ref(B3_C)] }))).toBe(true);
    // Removing every installed import keeps what was evaluated.
    expect(withEvaluatedLibrary(extended, evaluatedLibraryOf({ library: [base] }))).toEqual(
      extended,
    );
    // A link that names no binding loads in place only as that exact link.
    expect(libraryReloadRequired(link(B3_B), link(B3_B))).toBe(false);
    expect(libraryReloadRequired(link(B3_B), link(B3_C))).toBe(true);
  });
});
