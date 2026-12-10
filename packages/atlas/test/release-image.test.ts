import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperations,
  admitNativeSolidDataOperationsArtifact,
  asReleaseImageId,
  bindNativeSolidDataOperations,
  boundNativeSolidDataOperationsOf,
  decodeNativeSolidDataOperations,
  encodeNativeSolidDataOperations,
  encodeReleaseImageManifest,
  isReleaseImageId,
  nfRecordIdOf,
  nfUnitIdOf,
  nativeDirectiveBindingName,
  nativeListRoutesV1,
  nativeRecordRoutesV1,
  nativeServerReferenceIdOf,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsEntryDigestV1,
  releaseImageIdOf,
  type NativeExportRosterRecord,
  type NativeRouterActionRecord,
  type NativeRouterQueryRecord,
  type NativeServerReferenceRecord,
  type NativeSolidDataOperations,
  type InterpreterInstanceId,
} from "../src";
import * as atlasPublicSurface from "../src";

const base = {
  tenantId: "t",
  v: "b3:" + "0".repeat(CANONICAL_DIGEST_HEX_LENGTH),
  carrierPath: "app/main.tsx",
  carrierModuleId: "b3:" + "1".repeat(CANONICAL_DIGEST_HEX_LENGTH),
  abi: {
    emitter: "karst-residue-emitter/1",
    loader: "karst-residue-loader/1",
    layout: "served-artifact-layout/1",
  },
  entries: [
    { key: "routes.json", digest: "b3:" + "a".repeat(CANONICAL_DIGEST_HEX_LENGTH) },
    { key: "nf.bin", digest: "b3:" + "b".repeat(CANONICAL_DIGEST_HEX_LENGTH) },
  ],
};

describe("releaseImageIdOf", () => {
  it("id is b3: + 64 lowercase hex and deterministic", async () => {
    const a = await releaseImageIdOf(base);
    expect(a).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(await releaseImageIdOf(base)).toBe(a);
  });

  it("entry order does not matter; entry key set does", async () => {
    const swapped = { ...base, entries: [...base.entries].reverse() };
    expect(await releaseImageIdOf(swapped)).toBe(await releaseImageIdOf(base));
    const extra = {
      ...base,
      entries: [
        ...base.entries,
        { key: "residue/module.js", digest: "b3:" + "c".repeat(CANONICAL_DIGEST_HEX_LENGTH) },
      ],
    };
    expect(await releaseImageIdOf(extra)).not.toBe(await releaseImageIdOf(base));
  });

  it("a changed entry digest changes the id (served bytes are committed)", async () => {
    const changed = {
      ...base,
      entries: [
        base.entries[0]!,
        { key: "nf.bin", digest: "b3:" + "c".repeat(CANONICAL_DIGEST_HEX_LENGTH) },
      ],
    };
    expect(await releaseImageIdOf(changed)).not.toBe(await releaseImageIdOf(base));
  });

  it("a changed abi.emitter changes the id; so do loader and layout", async () => {
    const baseId = await releaseImageIdOf(base);
    expect(
      await releaseImageIdOf({
        ...base,
        abi: { ...base.abi, emitter: "karst-residue-emitter/2" },
      }),
    ).not.toBe(baseId);
    expect(
      await releaseImageIdOf({
        ...base,
        abi: { ...base.abi, loader: "karst-residue-loader/2" },
      }),
    ).not.toBe(baseId);
    expect(
      await releaseImageIdOf({
        ...base,
        abi: { ...base.abi, layout: "served-artifact-layout/2" },
      }),
    ).not.toBe(baseId);
  });

  it("duplicate entry keys are refused (RangeError)", () => {
    expect(() =>
      encodeReleaseImageManifest({
        ...base,
        entries: [
          { key: "routes.json", digest: "b3:" + "a".repeat(CANONICAL_DIGEST_HEX_LENGTH) },
          { key: "routes.json", digest: "b3:" + "b".repeat(CANONICAL_DIGEST_HEX_LENGTH) },
        ],
      }),
    ).toThrow(RangeError);
  });

  it("unpaired surrogates refuse KST_SERVED_IMAGE_IDENTITY_MISMATCH manifest-shape; U+FFFD and paired surrogates encode", async () => {
    const unpaired = String.fromCharCode(0xd800);
    const loneLow = String.fromCharCode(0xdc00);
    expect(() => encodeReleaseImageManifest({ ...base, tenantId: unpaired })).toThrow(
      expect.objectContaining({
        name: "ReleaseImageError",
        code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
        params: { reason: "manifest-shape" },
      }),
    );
    expect(() => encodeReleaseImageManifest({ ...base, tenantId: `x${unpaired}y` })).toThrow(
      expect.objectContaining({
        code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
        params: { reason: "manifest-shape" },
      }),
    );
    expect(() => encodeReleaseImageManifest({ ...base, tenantId: loneLow })).toThrow(
      expect.objectContaining({
        code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
        params: { reason: "manifest-shape" },
      }),
    );
    expect(() =>
      encodeReleaseImageManifest({
        ...base,
        abi: { ...base.abi, loader: unpaired },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
        params: { reason: "manifest-shape" },
      }),
    );
    expect(() => encodeReleaseImageManifest({ ...base, tenantId: "\uFFFD" })).not.toThrow();
    expect(() => encodeReleaseImageManifest({ ...base, tenantId: "\u{1F600}" })).not.toThrow();
    const fffd = await releaseImageIdOf({ ...base, tenantId: "\uFFFD" });
    expect(fffd).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
  });

  it("encoding is length-prefixed and injective: {tenantId:'ab', v:'c'} ≠ {tenantId:'a', v:'bc'}", () => {
    const abThenC = encodeReleaseImageManifest({
      ...base,
      tenantId: "ab",
      v: "c",
    });
    const aThenBc = encodeReleaseImageManifest({
      ...base,
      tenantId: "a",
      v: "bc",
    });
    expect(Buffer.from(abThenC).equals(Buffer.from(aThenBc))).toBe(false);
  });

  it("isReleaseImageId / asReleaseImageId accept the shape and refuse others", () => {
    const ok = "b3:" + "d".repeat(CANONICAL_DIGEST_HEX_LENGTH);
    expect(isReleaseImageId(ok)).toBe(true);
    expect(asReleaseImageId(ok)).toBe(ok);

    expect(isReleaseImageId("b3:" + "D".repeat(CANONICAL_DIGEST_HEX_LENGTH))).toBe(false);
    expect(isReleaseImageId("b3:" + "d".repeat(63))).toBe(false);
    expect(isReleaseImageId("sha:" + "d".repeat(64))).toBe(false);
    expect(isReleaseImageId(null)).toBe(false);
    expect(isReleaseImageId(undefined)).toBe(false);
    expect(isReleaseImageId(1)).toBe(false);
    expect(() => asReleaseImageId("not-an-id")).toThrow(RangeError);
  });

  it("carrierPath '' (no carrier) is a distinct input from any non-empty path", async () => {
    const emptyCarrier = { ...base, carrierPath: "", carrierModuleId: "" };
    expect(await releaseImageIdOf(emptyCarrier)).not.toBe(await releaseImageIdOf(base));
    expect(await releaseImageIdOf(emptyCarrier)).not.toBe(
      await releaseImageIdOf({ ...base, carrierPath: "x" }),
    );
  });
});

describe("nativeDirectiveBindingName", () => {
  it("injectively carries the complete canonical callable id", () => {
    const sharedPrefix = `b3:${"a".repeat(16)}`;
    const left = nativeDirectiveBindingName(`${sharedPrefix}${"0".repeat(16)}`);
    const right = nativeDirectiveBindingName(`${sharedPrefix}${"1".repeat(16)}`);
    expect(left).not.toBe(right);
    expect(left).toContain(Buffer.from(`${sharedPrefix}${"0".repeat(16)}`, "utf8").toString("hex"));
  });
});

describe("nativeServerReferenceIdOf", () => {
  const identity = {
    callableId: "load",
    callableVersion: "operation:1",
    transport: "query",
    activationId: "activation:1",
  } as const;

  it("binds callable, version, transport and activation", () => {
    const expected = nativeServerReferenceIdOf(identity);
    expect(expected).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const changed of [
      { ...identity, callableId: "other" },
      { ...identity, callableVersion: "operation:2" },
      { ...identity, transport: "operation" as const },
      { ...identity, activationId: "activation:2" },
    ]) {
      expect(nativeServerReferenceIdOf(changed)).not.toBe(expected);
    }
  });

  it("does not take the artifact programId", () => {
    const withProgram = { ...identity, programId: "program:unrelated-edit" };
    expect(nativeServerReferenceIdOf(withProgram)).toBe(nativeServerReferenceIdOf(identity));
  });
});

describe("linked NF identity", () => {
  it("mints unit and record ids synchronously under distinct domains", () => {
    const bytes = new TextEncoder().encode('{"abi":"x"}');
    const unit = nfUnitIdOf(bytes);
    const record = nfRecordIdOf(bytes);

    expect(unit).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(record).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(nfUnitIdOf(bytes.slice())).toBe(unit);
    expect(unit).not.toBe(record);
    expect(nfUnitIdOf(new TextEncoder().encode('{"abi":"y"}'))).not.toBe(unit);
  });

  it("exposes InterpreterInstanceId only as an opaque string type", () => {
    expectTypeOf<InterpreterInstanceId>().toBeString();
    expect(atlasPublicSurface).not.toHaveProperty("asInterpreterInstanceId");
    expect(atlasPublicSurface).not.toHaveProperty("mintInterpreterInstanceId");
    expect(atlasPublicSurface).not.toHaveProperty("interpreterInstanceIdOf");
  });
});

function closedExports(input: {
  readonly serverReferences: readonly NativeServerReferenceRecord[];
  readonly queries: readonly NativeRouterQueryRecord[];
  readonly actions: readonly NativeRouterActionRecord[];
}): NativeExportRosterRecord[] {
  const rows = [
    ...input.serverReferences.map((row) => ({
      modulePath: row.modulePath,
      exportName: row.exportName,
      projectionId: row.serverReferenceId,
    })),
    ...input.queries.map((row) => ({
      modulePath: row.modulePath,
      exportName: row.exportName,
      projectionId: row.queryId,
    })),
    ...input.actions.map((row) => ({
      modulePath: "app/actions.tsx",
      exportName: row.actionProjectionId,
      projectionId: row.actionProjectionId,
    })),
  ];
  return rows.flatMap((row) => (["client", "server"] as const).map((side) => ({ ...row, side })));
}

function routerOutput(
  routes: NativeSolidDataOperations["routes"],
  reads: NativeSolidDataOperations["reads"],
): NativeSolidDataOperations["router"] {
  const root = routes.find((route) => route.parentRouteId === undefined);
  if (root === undefined) throw new Error("native Router fixture requires one root");
  return {
    rootRouteId: root.routeId,
    routes: routes.map((route) => ({
      routeId: route.routeId,
      pathContract: route.pathContract,
      children: routes
        .filter((candidate) => candidate.parentRouteId === route.routeId)
        .map((candidate) => candidate.routeId),
      preloadQueryUseSiteIds: reads
        .filter(
          (read) =>
            read.ownerRouteIds.length === 1 &&
            read.ownerRouteIds[0] === route.routeId &&
            read.settlement === "route-preload",
        )
        .map((read) => read.queryUseSiteId),
    })),
  };
}

const nativeOperationsBase: Omit<NativeSolidDataOperations, "exports"> = {
  revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [
    {
      serverReferenceId: "ref:save",
      transport: "operation",
      callableId: "tasks.save",
      declarationId: "decl:save",
      callableVersion: "tasks.save.v1",
      modulePath: "app/data.tsx",
      exportName: "saveTask",
    },
    {
      serverReferenceId: "ref:list",
      transport: "query",
      callableId: "tasks.list.source",
      declarationId: "decl:list-source",
      callableVersion: "tasks.list.callable.v1",
      modulePath: "app/data.tsx",
      exportName: "listTasksSource",
    },
  ],
  queries: [
    {
      queryId: "tasks.list",
      queryVersion: "tasks.list.v1",
      declarationId: "decl:list-query",
      sourceServerReferenceId: "ref:list",
      routerKey: "tasks",
      modulePath: "app/data.tsx",
      exportName: "listTasks",
    },
  ],
  actions: [
    {
      actionProjectionId: "action:save",
      declarationSiteId: "site:save-action",
      serverReferenceId: "ref:save",
    },
  ],
  router: {
    rootRouteId: "/",
    routes: [
      {
        routeId: "/",
        pathContract: "/",
        children: [],
        preloadQueryUseSiteIds: ["use:tasks"],
      },
    ],
  },
  routes: [
    {
      routeId: "/",
      pathContract: "/",
      preloadSiteId: "preload:root",
    },
  ],
  reads: [
    {
      queryUseSiteId: "use:tasks",
      ownerId: "TaskList@app",
      occurrence: "tasks",
      queryId: "tasks.list",
      queryVersion: "tasks.list.v1",
      ownerRouteIds: ["/"],
      arguments: [],
      settlement: "route-preload",
    },
  ],
  activeView: [
    {
      leafRouteId: "/",
      queryUseSiteId: "use:tasks",
    },
  ],
};

const nativeOperations = {
  ...nativeOperationsBase,
  exports: closedExports(nativeOperationsBase),
} satisfies NativeSolidDataOperations;

const saveQueryReference: NativeServerReferenceRecord = {
  serverReferenceId: "ref:save-query",
  transport: "query",
  callableId: "tasks.save",
  declarationId: "decl:save",
  callableVersion: "tasks.save.v1",
  modulePath: "app/data.tsx",
  exportName: "saveTaskQuery",
};

function withServerReferences(
  serverReferences: readonly NativeServerReferenceRecord[],
): NativeSolidDataOperations {
  const operations = { ...nativeOperations, serverReferences };
  return { ...operations, exports: closedExports(operations) };
}

const dualTransportOperations = withServerReferences([
  nativeOperations.serverReferences[0]!,
  saveQueryReference,
  nativeOperations.serverReferences[1]!,
]);

function expectRefuse(value: unknown, reason: string, at?: string): void {
  expect(() => admitNativeSolidDataOperations(value)).toThrow(
    expect.objectContaining({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason,
      ...(at === undefined ? {} : { at }),
    }),
  );
}

describe("native Solid data-operation image entry", () => {
  it("binds closed optimistic mappings into the exact encoded image", () => {
    const mapping = {
      revision: 1 as const,
      mappingSiteId: "site:optimism:0",
      actionSiteId: "site:save-action",
      actionProjectionId: "action:save",
      operationServerReferenceId: "ref:save",
      querySiteId: "decl:list-query",
      queryServerReferenceId: "ref:list",
      queryArguments: [{ kind: "argument" as const, index: 0, path: [] }],
      predictions: [
        { op: "remove" as const, key: { kind: "argument" as const, index: 1, path: [] } },
      ],
      view: { kind: "list" as const, key: "id" },
    };
    const mapped = { ...nativeOperations, optimisticMappings: [mapping] };
    const admitted = admitNativeSolidDataOperations(mapped);
    expect(admitted.optimisticMappings).toEqual([mapping]);
    expect(Object.isFrozen(admitted.optimisticMappings?.[0])).toBe(true);
    const bytes = encodeNativeSolidDataOperations(mapped);
    expect(bytes).not.toEqual(encodeNativeSolidDataOperations(nativeOperations));
    expect(decodeNativeSolidDataOperations(bytes)).toEqual(admitted);
    expectRefuse(
      {
        ...mapped,
        optimisticMappings: [mapping, { ...mapping, mappingSiteId: "site:optimism:1" }],
      },
      "duplicate-optimistic-mapping",
    );
    expectRefuse(
      { ...mapped, optimisticMappings: [{ ...mapping, queryServerReferenceId: "ref:other" }] },
      "missing-optimistic-query",
    );
  });

  // A query site is the declaration's content id: two files may hold the same query.
  it("maps one action onto the same query declaration in two files", () => {
    const twinReference = {
      ...nativeOperations.serverReferences[1]!,
      serverReferenceId: "ref:list-twin",
      callableId: "twin.list.source",
      modulePath: "app/twin.tsx",
    };
    const twinQuery = {
      ...nativeOperations.queries[0]!,
      queryId: "twin.list",
      modulePath: "app/twin.tsx",
      sourceServerReferenceId: "ref:list-twin",
    };
    const mapping = {
      revision: 1 as const,
      mappingSiteId: "site:optimism:0",
      actionSiteId: "site:save-action",
      actionProjectionId: "action:save",
      operationServerReferenceId: "ref:save",
      querySiteId: "decl:list-query",
      queryServerReferenceId: "ref:list",
      queryArguments: [],
      predictions: [
        { op: "remove" as const, key: { kind: "argument" as const, index: 0, path: [] } },
      ],
      view: { kind: "list" as const, key: "id" },
    };
    const twinMapping = {
      ...mapping,
      mappingSiteId: "site:optimism:1",
      queryServerReferenceId: "ref:list-twin",
    };
    const twinned = {
      ...nativeOperationsBase,
      serverReferences: [...nativeOperations.serverReferences, twinReference],
      queries: [...nativeOperations.queries, twinQuery],
      optimisticMappings: [mapping, twinMapping],
    };
    const operations = { ...twinned, exports: closedExports(twinned) };
    expect(admitNativeSolidDataOperations(operations).optimisticMappings).toHaveLength(2);
    expectRefuse(
      {
        ...operations,
        optimisticMappings: [mapping, { ...twinMapping, queryServerReferenceId: "ref:list" }],
      },
      "duplicate-optimistic-mapping",
    );
  });

  // Two files hold the same action declaration: one action site under two projections.
  it("maps the same action declaration in two files onto one query", () => {
    const twinOperation = {
      ...nativeOperations.serverReferences[0]!,
      serverReferenceId: "ref:save-twin",
      callableId: "twin.save",
      modulePath: "app/twin.tsx",
    };
    const twinAction = {
      ...nativeOperations.actions[0]!,
      actionProjectionId: "action:save-twin",
      serverReferenceId: "ref:save-twin",
    };
    const mapping = {
      revision: 1 as const,
      mappingSiteId: "site:optimism:0",
      actionSiteId: "site:save-action",
      actionProjectionId: "action:save",
      operationServerReferenceId: "ref:save",
      querySiteId: "decl:list-query",
      queryServerReferenceId: "ref:list",
      queryArguments: [],
      predictions: [
        { op: "remove" as const, key: { kind: "argument" as const, index: 0, path: [] } },
      ],
      view: { kind: "list" as const, key: "id" },
    };
    const twinMapping = {
      ...mapping,
      mappingSiteId: "site:optimism:1",
      actionProjectionId: "action:save-twin",
      operationServerReferenceId: "ref:save-twin",
    };
    const twinned = {
      ...nativeOperationsBase,
      serverReferences: [...nativeOperations.serverReferences, twinOperation],
      actions: [...nativeOperations.actions, twinAction],
      optimisticMappings: [mapping, twinMapping],
    };
    const operations = { ...twinned, exports: closedExports(twinned) };
    expect(admitNativeSolidDataOperations(operations).optimisticMappings).toHaveLength(2);
  });

  it("decodes a native data entry once and returns the admitted entry to later readers", () => {
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      // Entries no other test in this file encodes.
      const variant = (callableVersion: string) => ({
        ...nativeOperations,
        serverReferences: nativeOperations.serverReferences.map((reference) => ({
          ...reference,
          callableVersion,
        })),
      });
      const bytes = encodeNativeSolidDataOperations(variant("decoded-once.v1"));
      const first = decodeNativeSolidDataOperations(bytes.slice());
      expect(decodeNativeSolidDataOperations(bytes.slice())).toBe(first);
      expect(counts.get("program.native-data-decode")).toBe(1);
      expect(counts.get("program.native-data-decode.reused")).toBe(1);
      // The issuing process holds the entry it encoded.
      const issued = admitNativeSolidDataOperationsArtifact(variant("issued.v1"));
      expect(decodeNativeSolidDataOperations(nativeSolidDataOperationsEntryBytesOf(issued))).toBe(
        issued.operations,
      );
      expect(counts.get("program.native-data-decode")).toBe(1);
      // Other bytes are decoded, and refuse when they are not canonical.
      expect(() => decodeNativeSolidDataOperations(Uint8Array.from([...bytes, 0]))).toThrow(
        expect.objectContaining({
          code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
          reason: "malformed-artifact",
        }),
      );
      expect(decodeNativeSolidDataOperations(bytes)).toBe(first);
    } finally {
      delete global.__karstWorkSinkV1;
    }
  });

  it("canonicalizes every collection into a deeply frozen detached artifact", () => {
    const reversed = {
      ...nativeOperations,
      serverReferences: [...nativeOperations.serverReferences].reverse(),
      queries: [...nativeOperations.queries],
      actions: [...nativeOperations.actions],
      routes: [...nativeOperations.routes],
      reads: [...nativeOperations.reads],
      activeView: [...nativeOperations.activeView],
      exports: [...nativeOperations.exports].reverse(),
    };
    const admitted = admitNativeSolidDataOperations(reversed);

    expect(admitted.serverReferences.map((row) => row.callableId)).toEqual([
      "tasks.list.source",
      "tasks.save",
    ]);
    expect(
      admitted.exports.map((row) => `${row.side}:${row.modulePath}:${row.exportName}`),
    ).toEqual([
      "client:app/actions.tsx:action:save",
      "client:app/data.tsx:listTasks",
      "client:app/data.tsx:listTasksSource",
      "client:app/data.tsx:saveTask",
      "server:app/actions.tsx:action:save",
      "server:app/data.tsx:listTasks",
      "server:app/data.tsx:listTasksSource",
      "server:app/data.tsx:saveTask",
    ]);
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.isFrozen(admitted.serverReferences)).toBe(true);
    expect(Object.isFrozen(admitted.serverReferences[0])).toBe(true);
    expect(Object.isFrozen(admitted.actions)).toBe(true);
    expect(Object.isFrozen(admitted.actions[0])).toBe(true);
    expect(Object.isFrozen(admitted.routes)).toBe(true);
    expect(Object.isFrozen(admitted.routes[0])).toBe(true);
    expect(Object.isFrozen(admitted.activeView)).toBe(true);
    expect(Object.isFrozen(admitted.activeView[0])).toBe(true);
    expect(Object.isFrozen(admitted.exports)).toBe(true);
    expect(Object.isFrozen(admitted.exports[0])).toBe(true);
    expect(Object.isFrozen(admitted.reads[0]!.arguments)).toBe(true);
    expect("parentRouteId" in admitted.routes[0]!).toBe(false);
    expect(encodeNativeSolidDataOperations(reversed)).toEqual(
      encodeNativeSolidDataOperations(nativeOperations),
    );
    const encoded = encodeNativeSolidDataOperations(admitted);
    expect(decodeNativeSolidDataOperations(encoded)).toEqual(admitted);
    expect(() => decodeNativeSolidDataOperations(Uint8Array.from([...encoded, 0]))).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "malformed-artifact",
        at: "encoded entry",
      }),
    );
    expect(admitNativeSolidDataOperations(admitted)).toEqual(admitted);
    reversed.serverReferences.length = 0;
    reversed.exports.length = 0;
    expect(admitted.serverReferences).toHaveLength(2);
    expect(admitted.exports).toHaveLength(8);
  });

  it("round-trips shuffled actions, routes and active-view rows", () => {
    const childRoute = {
      routeId: "/projects/:id",
      parentRouteId: "/",
      pathContract: "/projects/:id",
    };
    const layoutRead = nativeOperations.reads[0]!;
    const leafRead = {
      ...layoutRead,
      queryUseSiteId: "use:project-tasks",
      ownerId: "ProjectTasks@app",
      occurrence: "project-tasks",
      ownerRouteIds: ["/projects/:id"],
    };
    const nested = {
      ...nativeOperations,
      router: routerOutput([childRoute, ...nativeOperations.routes], [leafRead, layoutRead]),
      routes: [childRoute, ...nativeOperations.routes],
      reads: [leafRead, layoutRead],
      activeView: [
        { leafRouteId: "/projects/:id", queryUseSiteId: "use:project-tasks" },
        { leafRouteId: "/projects/:id", queryUseSiteId: "use:tasks" },
      ],
    };
    const shuffled = {
      ...nested,
      actions: [...nested.actions],
      routes: [...nested.routes].reverse(),
      reads: [...nested.reads].reverse(),
      activeView: [...nested.activeView].reverse(),
    };
    const admitted = admitNativeSolidDataOperations(shuffled);
    expect(admitted.routes.map((row) => row.routeId)).toEqual(["/", "/projects/:id"]);
    expect(admitted.reads.map((row) => row.queryUseSiteId)).toEqual([
      "use:project-tasks",
      "use:tasks",
    ]);
    expect(admitted.activeView.map((row) => row.queryUseSiteId)).toEqual([
      "use:project-tasks",
      "use:tasks",
    ]);
    expect(encodeNativeSolidDataOperations(shuffled)).toEqual(
      encodeNativeSolidDataOperations(nested),
    );
  });

  it("canonicalizes object owner routes but refuses noncanonical and earlier-revision bytes", () => {
    const routes = [
      nativeOperations.routes[0]!,
      { routeId: "/a", parentRouteId: "/", pathContract: "/a" },
      { routeId: "/b", parentRouteId: "/", pathContract: "/b" },
    ];
    const shared = {
      ...nativeOperations,
      router: routerOutput(routes, []),
      routes,
      reads: [
        {
          ...nativeOperations.reads[0]!,
          ownerRouteIds: ["/b", "/a"],
          arguments: [],
          settlement: "active-key" as const,
        },
      ],
      activeView: [
        { leafRouteId: "/a", queryUseSiteId: "use:tasks" },
        { leafRouteId: "/b", queryUseSiteId: "use:tasks" },
      ],
    };
    const admitted = admitNativeSolidDataOperations(shared);
    expect(admitted.reads[0]?.ownerRouteIds).toEqual(["/a", "/b"]);

    const encoded = encodeNativeSolidDataOperations(shared);
    const ownerBytes = new TextEncoder().encode('["/a","/b"]');
    const ownerMatches = [...encoded.keys()].filter((index) =>
      ownerBytes.every((byte, offset) => encoded[index + offset] === byte),
    );
    expect(ownerMatches).toHaveLength(2);
    const ownerAt = ownerMatches[1]!;
    const noncanonical = encoded.slice();
    noncanonical.set(new TextEncoder().encode('["/b","/a"]'), ownerAt);
    expect(() => decodeNativeSolidDataOperations(noncanonical)).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "malformed-artifact",
        at: "encoded entry",
      }),
    );

    const earlierRevision = encoded.slice();
    const domain = new TextEncoder().encode('"revision":5');
    const domainAt = earlierRevision.findIndex((_byte, index) =>
      domain.every((byte, offset) => earlierRevision[index + offset] === byte),
    );
    expect(domainAt).toBeGreaterThanOrEqual(0);
    earlierRevision[domainAt + domain.length - 1] = "4".charCodeAt(0);
    expect(() => decodeNativeSolidDataOperations(earlierRevision)).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "malformed-artifact",
        at: "encoded entry",
      }),
    );
  });

  it("refuses active-key owner routes that overlap on one leaf", () => {
    const routes = [
      nativeOperations.routes[0]!,
      { routeId: "/child", parentRouteId: "/", pathContract: "/child" },
    ];
    const read = {
      ...nativeOperations.reads[0]!,
      ownerRouteIds: ["/", "/child"],
      arguments: [],
      settlement: "active-key" as const,
    };
    expectRefuse(
      {
        ...nativeOperations,
        router: routerOutput(routes, []),
        routes,
        reads: [read],
        activeView: [{ leafRouteId: "/child", queryUseSiteId: "use:tasks" }],
      },
      "active-view",
    );
  });

  it("requires the emitted server Router tree to match but not derive from route sidecars", () => {
    expectRefuse(
      {
        ...nativeOperations,
        router: {
          ...nativeOperations.router,
          routes: [
            {
              ...nativeOperations.router.routes[0]!,
              pathContract: "/forged",
            },
          ],
        },
      },
      "roster-disagreement",
      "router:/:sidecar",
    );
    expectRefuse(
      {
        ...nativeOperations,
        router: {
          ...nativeOperations.router,
          routes: [
            {
              ...nativeOperations.router.routes[0]!,
              preloadQueryUseSiteIds: [],
            },
          ],
        },
      },
      "roster-disagreement",
      "router:preload-roster",
    );

    const childRoute = {
      routeId: "/child",
      parentRouteId: "/",
      pathContract: "/child",
    };
    const childRead = {
      ...nativeOperations.reads[0]!,
      queryUseSiteId: "use:child",
      ownerId: "Child@app",
      occurrence: "child",
      ownerRouteIds: [childRoute.routeId],
    };
    const routes = [...nativeOperations.routes, childRoute];
    const reads = [...nativeOperations.reads, childRead];
    const activeView = [
      { leafRouteId: childRoute.routeId, queryUseSiteId: "use:tasks" },
      { leafRouteId: childRoute.routeId, queryUseSiteId: childRead.queryUseSiteId },
    ];
    expectRefuse(
      {
        ...nativeOperations,
        router: {
          ...routerOutput(routes, reads),
          routes: routerOutput(routes, reads).routes.map((route) =>
            route.routeId === "/" ? { ...route, children: [] } : route,
          ),
        },
        routes,
        reads,
        activeView,
      },
      "roster-disagreement",
      "router:/child:unreachable",
    );
  });

  describe("record routes", () => {
    // root "/" ─┬─ "/people/:id"   record people
    //           ├─ "/orgs" ─── "/:id"  record orgs (nested parent path)
    //           └─ "/staff/:id"    record people (later in route order: loses)
    const routes = [
      ...nativeOperations.routes,
      { routeId: "people", parentRouteId: "/", pathContract: "/people/:id" },
      { routeId: "orgs", parentRouteId: "/", pathContract: "/orgs" },
      { routeId: "org", parentRouteId: "orgs", pathContract: "/:id" },
      { routeId: "staff", parentRouteId: "/", pathContract: "/staff/:id" },
    ];
    const records: Readonly<Record<string, string>> = {
      people: "people",
      org: "orgs",
      staff: "people",
    };
    const withRecords = (record: Readonly<Record<string, string>> = records) => {
      const router = routerOutput(routes, nativeOperations.reads);
      return {
        ...nativeOperations,
        routes,
        activeView: [...new Set(["people", "org", "staff"])].map((leafRouteId) => ({
          leafRouteId,
          queryUseSiteId: "use:tasks",
        })),
        router: {
          ...router,
          routes: router.routes.map((route) =>
            record[route.routeId] === undefined
              ? route
              : { ...route, record: record[route.routeId]! },
          ),
        },
      };
    };

    it("round-trips record rows through the canonical bytes and digest", () => {
      const bytes = encodeNativeSolidDataOperations(withRecords());
      const decoded = decodeNativeSolidDataOperations(bytes);
      expect(decoded.router.routes.find((route) => route.routeId === "people")?.record).toBe(
        "people",
      );
      expect(decoded.router.routes.find((route) => route.routeId === "orgs")).not.toHaveProperty(
        "record",
      );
      expect(encodeNativeSolidDataOperations(decoded)).toEqual(bytes);
      expect(bytes).not.toEqual(encodeNativeSolidDataOperations(withRecords({ people: "people" })));
    });

    it("maps each collection to the full paths of its record routes in route order", () => {
      const admitted = admitNativeSolidDataOperations(withRecords());
      expect([...nativeRecordRoutesV1(admitted.router)]).toEqual([
        ["people", ["/people/:id", "/staff/:id"]],
        ["orgs", ["/orgs/:id"]],
      ]);
      // Route order is the child order, not the canonical row order (rows sort by route id).
      const reordered = {
        ...admitted.router,
        routes: admitted.router.routes.map((route) =>
          route.routeId === "/" ? { ...route, children: ["staff", "orgs", "people"] } : route,
        ),
      };
      expect(nativeRecordRoutesV1(reordered).get("people")).toEqual(["/staff/:id", "/people/:id"]);
      expect(
        nativeRecordRoutesV1(admitNativeSolidDataOperations(nativeOperations).router).size,
      ).toBe(0);
    });

    it("round-trips list rows and maps each collection to its leaf list routes without parameters", () => {
      // "org" (/orgs/:id) and "all" (/all-orgs) both name orgs; the parameterised one is skipped.
      const listed = [...routes, { routeId: "all", parentRouteId: "/", pathContract: "/all-orgs" }];
      const withLists = (lists: Readonly<Record<string, string>>) => {
        const router = routerOutput(listed, nativeOperations.reads);
        return {
          ...nativeOperations,
          routes: listed,
          activeView: ["people", "org", "staff", "all"].map((leafRouteId) => ({
            leafRouteId,
            queryUseSiteId: "use:tasks",
          })),
          router: {
            ...router,
            routes: router.routes.map((route) =>
              lists[route.routeId] === undefined
                ? route
                : { ...route, list: lists[route.routeId]! },
            ),
          },
        };
      };
      const bytes = encodeNativeSolidDataOperations(withLists({ org: "orgs", all: "orgs" }));
      const decoded = decodeNativeSolidDataOperations(bytes);
      expect(decoded.router.routes.find((route) => route.routeId === "all")?.list).toBe("orgs");
      expect(decoded.router.routes.find((route) => route.routeId === "people")).not.toHaveProperty(
        "list",
      );
      expect(encodeNativeSolidDataOperations(decoded)).toEqual(bytes);
      expect([...nativeListRoutesV1(decoded.router)]).toEqual([["orgs", ["/all-orgs"]]]);
      expect(
        nativeListRoutesV1(admitNativeSolidDataOperations(withLists({ org: "orgs" })).router).size,
      ).toBe(0);
      // A list route is a leaf page: one with children refuses.
      expectRefuse(withLists({ orgs: "orgs" }), "malformed-artifact", "router:orgs:list");
    });

    it("refuses a record route whose full path is not `:id`-only", () => {
      expectRefuse(withRecords({ orgs: "orgs" }), "malformed-artifact", "router:orgs:record");
      expectRefuse(withRecords({ "/": "people" }), "malformed-artifact", "router:/:record");
      expectRefuse(
        {
          ...withRecords(),
          router: {
            ...withRecords().router,
            routes: withRecords().router.routes.map((route) =>
              route.routeId === "people" ? { ...route, record: "" } : route,
            ),
          },
        },
        "malformed-artifact",
      );
    });
  });

  it("admits the same module, declaration, callable and version as operation and query with distinct reference ids and export names", () => {
    const reversed = withServerReferences([...dualTransportOperations.serverReferences].reverse());
    const admitted = admitNativeSolidDataOperations(reversed);
    const canonical = admitNativeSolidDataOperations(dualTransportOperations);

    expect(admitted).toEqual(canonical);
    expect(
      admitted.serverReferences.map((row) => [
        row.modulePath,
        row.declarationId,
        row.callableId,
        row.callableVersion,
        row.transport,
        row.serverReferenceId,
        row.exportName,
      ]),
    ).toEqual([
      [
        "app/data.tsx",
        "decl:list-source",
        "tasks.list.source",
        "tasks.list.callable.v1",
        "query",
        "ref:list",
        "listTasksSource",
      ],
      [
        "app/data.tsx",
        "decl:save",
        "tasks.save",
        "tasks.save.v1",
        "operation",
        "ref:save",
        "saveTask",
      ],
      [
        "app/data.tsx",
        "decl:save",
        "tasks.save",
        "tasks.save.v1",
        "query",
        "ref:save-query",
        "saveTaskQuery",
      ],
    ]);
    expect(
      admitted.exports.filter((row) => row.side === "client").map((row) => row.exportName),
    ).toEqual(expect.arrayContaining(["saveTask", "saveTaskQuery"]));
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.isFrozen(admitted.serverReferences)).toBe(true);
    expect(Object.isFrozen(admitted.serverReferences[1])).toBe(true);
    expect(admitNativeSolidDataOperations(admitted)).toEqual(admitted);
    expect(encodeNativeSolidDataOperations(reversed)).toEqual(
      encodeNativeSolidDataOperations(dualTransportOperations),
    );
  });

  it("binds dual-transport encode bytes to the computed ReleaseImageId", async () => {
    const bytes = encodeNativeSolidDataOperations(dualTransportOperations);
    const digest = nativeSolidDataOperationsEntryDigestV1(bytes);
    const imageManifest = {
      ...base,
      entries: [...base.entries, { key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY, digest }],
    };
    const imageId = await releaseImageIdOf(imageManifest);

    await expect(
      bindNativeSolidDataOperations({
        operations: dualTransportOperations,
        imageManifest,
        releaseImageId: imageId,
      }),
    ).resolves.toMatchObject({
      releaseImageId: imageId,
      operations: admitNativeSolidDataOperations(dualTransportOperations),
    });
  });

  it("admits multiple distinctly keyed query projections from one callable", () => {
    const secondQuery = {
      queryId: "tasks.list.admin",
      queryVersion: "tasks.list.admin.v1",
      declarationId: "decl:list-admin",
      sourceServerReferenceId: "ref:list",
      routerKey: "tasks-admin",
      modulePath: "app/data.tsx",
      exportName: "listTasksAdmin",
    };
    const many = {
      ...nativeOperations,
      queries: [...nativeOperations.queries, secondQuery],
    };
    const admitted = admitNativeSolidDataOperations({
      ...many,
      exports: closedExports(many),
    });
    expect(admitted.queries.map((row) => row.queryId)).toEqual(["tasks.list", "tasks.list.admin"]);
    expect(admitted.queries.every((row) => row.sourceServerReferenceId === "ref:list")).toBe(true);
    expect(
      admitted.serverReferences.find((row) => row.serverReferenceId === "ref:list"),
    ).toMatchObject({ callableVersion: "tasks.list.callable.v1" });
    expect(admitted.queries.map((row) => row.queryVersion)).toEqual([
      "tasks.list.v1",
      "tasks.list.admin.v1",
    ]);
  });

  it("admits equal query declaration ids in distinct modules", () => {
    const secondQuery = {
      ...nativeOperations.queries[0]!,
      queryId: "tasks.list.other",
      routerKey: "tasks-other",
      modulePath: "app/other.tsx",
      exportName: "listOtherTasks",
    };
    const many = {
      ...nativeOperations,
      queries: [...nativeOperations.queries, secondQuery],
    };
    const admitted = admitNativeSolidDataOperations({
      ...many,
      exports: closedExports(many),
    });

    expect(admitted.queries.map((row) => [row.modulePath, row.declarationId])).toEqual([
      ["app/data.tsx", "decl:list-query"],
      ["app/other.tsx", "decl:list-query"],
    ]);
  });

  it("separates callable version from query projection version", () => {
    const shifted = {
      ...nativeOperations,
      queries: [{ ...nativeOperations.queries[0]!, queryVersion: "tasks.list.v2" }],
      reads: [{ ...nativeOperations.reads[0]!, queryVersion: "tasks.list.v2" }],
    };
    const admitted = admitNativeSolidDataOperations(shifted);
    expect(
      admitted.serverReferences.find((row) => row.serverReferenceId === "ref:list"),
    ).toMatchObject({ callableVersion: "tasks.list.callable.v1" });
    expect(admitted.queries[0]).toMatchObject({ queryVersion: "tasks.list.v2" });
  });

  it("refuses duplicate server-reference, declaration and callable-transport identities", () => {
    expectRefuse(
      {
        ...nativeOperations,
        serverReferences: [
          nativeOperations.serverReferences[0],
          { ...nativeOperations.serverReferences[0], exportName: "other" },
        ],
      },
      "duplicate-server-reference",
    );
    expectRefuse(
      {
        ...nativeOperations,
        serverReferences: [
          nativeOperations.serverReferences[0],
          {
            ...nativeOperations.serverReferences[0]!,
            serverReferenceId: "ref:save-other",
            declarationId: "decl:save",
            exportName: "other",
          },
        ],
      },
      "duplicate-server-reference",
    );
    expectRefuse(
      {
        ...nativeOperations,
        serverReferences: [
          nativeOperations.serverReferences[0],
          {
            ...nativeOperations.serverReferences[0]!,
            serverReferenceId: "ref:save-other",
            declarationId: "decl:save-other",
            exportName: "saveTaskOther",
          },
        ],
      },
      "duplicate-server-reference",
    );
  });

  it("admits distinct authored sites whose normalized declarations deduplicate", () => {
    const operations = admitNativeSolidDataOperations(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        {
          ...nativeOperations.serverReferences[0]!,
          serverReferenceId: "ref:save-other",
          callableId: "tasks.save.other",
          callableVersion: "tasks.save.other.v1",
          exportName: "saveTaskOther",
        },
        nativeOperations.serverReferences[1]!,
      ]),
    );
    expect(operations.serverReferences.map((row) => row.callableId)).toContain("tasks.save.other");
    const queries = admitNativeSolidDataOperations(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        saveQueryReference,
        {
          ...saveQueryReference,
          serverReferenceId: "ref:save-query-other",
          callableId: "tasks.save.other",
          callableVersion: "tasks.save.other.v1",
          exportName: "saveTaskQueryOther",
        },
        nativeOperations.serverReferences[1]!,
      ]),
    );
    expect(queries.serverReferences.map((row) => row.callableId)).toContain("tasks.save.other");
  });

  it("admits dual transport rows for distinct sites whose declaration bodies deduplicate", () => {
    const admitted = admitNativeSolidDataOperations(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        {
          ...saveQueryReference,
          callableId: "tasks.save.forged",
          callableVersion: "tasks.save.forged.v1",
        },
        nativeOperations.serverReferences[1]!,
      ]),
    );
    expect(
      admitted.serverReferences.find(
        (row) => row.transport === "query" && row.callableId === "tasks.save.forged",
      )?.callableId,
    ).toBe("tasks.save.forged");
  });

  it("refuses the same declaration subject and callable with differing callable versions", () => {
    expectRefuse(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        {
          ...saveQueryReference,
          callableVersion: "tasks.save.v2",
        },
        nativeOperations.serverReferences[1]!,
      ]),
      "duplicate-server-reference",
      "tasks.save",
    );
  });

  it("refuses the same callable across transports with different declaration ids", () => {
    expectRefuse(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        {
          ...saveQueryReference,
          declarationId: "decl:save-query",
        },
        nativeOperations.serverReferences[1]!,
      ]),
      "duplicate-server-reference",
      "tasks.save",
    );
  });

  it("refuses the same callable across transports with different module paths", () => {
    expectRefuse(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        {
          ...saveQueryReference,
          modulePath: "app/queries.tsx",
        },
        nativeOperations.serverReferences[1]!,
      ]),
      "duplicate-server-reference",
      "tasks.save",
    );
  });

  it("admits equal declarationId values in distinct modules for distinct callables", () => {
    const admitted = admitNativeSolidDataOperations(
      withServerReferences([
        nativeOperations.serverReferences[0]!,
        {
          serverReferenceId: "ref:other",
          transport: "operation",
          callableId: "other.save",
          declarationId: "decl:save",
          callableVersion: "other.save.v1",
          modulePath: "app/other.tsx",
          exportName: "saveOther",
        },
        nativeOperations.serverReferences[1]!,
      ]),
    );
    expect(admitted.serverReferences.filter((row) => row.declarationId === "decl:save")).toEqual([
      expect.objectContaining({
        callableId: "other.save",
        callableVersion: "other.save.v1",
        modulePath: "app/other.tsx",
        transport: "operation",
        exportName: "saveOther",
      }),
      expect.objectContaining({
        callableId: "tasks.save",
        callableVersion: "tasks.save.v1",
        modulePath: "app/data.tsx",
        transport: "operation",
        exportName: "saveTask",
      }),
    ]);
  });

  it("keeps query and action projections on their required transport when both exist", () => {
    const dual = dualTransportOperations;
    expectRefuse(
      {
        ...dual,
        queries: [
          {
            ...dual.queries[0]!,
            sourceServerReferenceId: "ref:save",
          },
        ],
      },
      "missing-query-source",
    );
    expectRefuse(
      {
        ...dual,
        actions: [
          {
            ...dual.actions[0]!,
            serverReferenceId: "ref:save-query",
          },
        ],
      },
      "missing-action-source",
    );
    const queryOnSaveQuery = {
      ...dual,
      queries: [
        {
          ...dual.queries[0]!,
          sourceServerReferenceId: "ref:save-query",
        },
      ],
    };
    expect(
      admitNativeSolidDataOperations(queryOnSaveQuery).queries[0]?.sourceServerReferenceId,
    ).toBe("ref:save-query");
    expect(admitNativeSolidDataOperations(dual).actions[0]?.serverReferenceId).toBe("ref:save");
  });

  it("refuses duplicate query identities and permits deduplicated bodies with shared Router keys", () => {
    expectRefuse(
      {
        ...nativeOperations,
        queries: [nativeOperations.queries[0], nativeOperations.queries[0]],
      },
      "duplicate-query",
    );
    const sameBody = admitNativeSolidDataOperations({
      ...nativeOperations,
      queries: [
        nativeOperations.queries[0],
        {
          ...nativeOperations.queries[0]!,
          queryId: "tasks.other",
          routerKey: "tasks-other",
        },
      ],
    });
    expect(sameBody.queries).toHaveLength(2);
    const sharedKey = admitNativeSolidDataOperations({
      ...nativeOperations,
      queries: [
        nativeOperations.queries[0],
        {
          ...nativeOperations.queries[0]!,
          queryId: "tasks.other",
          declarationId: "decl:other-query",
        },
      ],
    });
    expect(sharedKey.queries.map((query) => query.routerKey)).toEqual([
      nativeOperations.queries[0]!.routerKey,
      nativeOperations.queries[0]!.routerKey,
    ]);
    expectRefuse(
      {
        ...nativeOperations,
        queries: [
          {
            ...nativeOperations.queries[0]!,
            queryId: "ref:save",
          },
        ],
      },
      "duplicate-query",
    );
  });

  // A declaration site may repeat: two files can hold the same action declaration.
  it("refuses duplicate action ids", () => {
    expectRefuse(
      {
        ...nativeOperations,
        actions: [nativeOperations.actions[0], nativeOperations.actions[0]],
      },
      "duplicate-action",
    );
    expectRefuse(
      {
        ...nativeOperations,
        actions: [
          {
            ...nativeOperations.actions[0]!,
            actionProjectionId: "tasks.list",
          },
        ],
      },
      "duplicate-action",
    );
  });

  it("refuses duplicate route ids, preload sites, query-use sites and exports", () => {
    expectRefuse(
      {
        ...nativeOperations,
        routes: [nativeOperations.routes[0], nativeOperations.routes[0]],
      },
      "duplicate-route",
    );
    expectRefuse(
      {
        ...nativeOperations,
        routes: [
          nativeOperations.routes[0],
          {
            routeId: "/other",
            parentRouteId: "/",
            pathContract: "/other",
            preloadSiteId: "preload:root",
          },
        ],
      },
      "duplicate-route",
    );
    expectRefuse(
      {
        ...nativeOperations,
        reads: [nativeOperations.reads[0], nativeOperations.reads[0]],
      },
      "duplicate-read",
    );
    expectRefuse(
      {
        ...nativeOperations,
        reads: [
          nativeOperations.reads[0],
          {
            ...nativeOperations.reads[0]!,
            queryUseSiteId: "use:other",
          },
        ],
      },
      "duplicate-read",
    );
    expectRefuse(
      {
        ...nativeOperations,
        exports: [
          ...nativeOperations.exports,
          { ...nativeOperations.exports[0]!, exportName: "shadow" },
        ],
      },
      "duplicate-export",
    );
    expectRefuse(
      {
        ...nativeOperations,
        activeView: [nativeOperations.activeView[0], nativeOperations.activeView[0]],
      },
      "duplicate-active-view",
    );
  });

  it("keeps composite identities injective when their strings contain NUL", () => {
    const firstLeaf = "leaf";
    const secondLeaf = "leaf\0use";
    const firstUse = "use\0site";
    const secondUse = "site";
    const routes = [
      nativeOperations.routes[0],
      { routeId: firstLeaf, parentRouteId: "/", pathContract: "/first" },
      { routeId: secondLeaf, parentRouteId: "/", pathContract: "/second" },
    ];
    const reads = [
      nativeOperations.reads[0],
      {
        ...nativeOperations.reads[0]!,
        queryUseSiteId: firstUse,
        ownerId: "owner:first",
        occurrence: "first",
        ownerRouteIds: [firstLeaf],
        settlement: "active-key" as const,
      },
      {
        ...nativeOperations.reads[0]!,
        queryUseSiteId: secondUse,
        ownerId: "owner:second",
        occurrence: "second",
        ownerRouteIds: [secondLeaf],
        settlement: "active-key" as const,
      },
    ];
    const sharedRows = [
      { leafRouteId: firstLeaf, queryUseSiteId: "use:tasks" },
      { leafRouteId: secondLeaf, queryUseSiteId: "use:tasks" },
    ];
    const collidingRows = [
      { leafRouteId: firstLeaf, queryUseSiteId: firstUse },
      { leafRouteId: secondLeaf, queryUseSiteId: secondUse },
    ];

    expectRefuse(
      {
        ...nativeOperations,
        router: routerOutput(routes, reads),
        routes,
        reads,
        activeView: [...sharedRows, collidingRows[0]],
      },
      "active-view",
    );
    expect(() =>
      admitNativeSolidDataOperations({
        ...nativeOperations,
        router: routerOutput(routes, reads),
        routes,
        reads,
        activeView: [...sharedRows, ...collidingRows],
      }),
    ).not.toThrow();

    const distinctReadPositions = {
      ...nativeOperations,
      reads: [
        { ...nativeOperations.reads[0]!, ownerId: "a", occurrence: "b\0c" },
        {
          ...nativeOperations.reads[0]!,
          queryUseSiteId: "use:other",
          ownerId: "a\0b",
          occurrence: "c",
        },
      ],
      activeView: [
        nativeOperations.activeView[0],
        { leafRouteId: "/", queryUseSiteId: "use:other" },
      ],
    };
    distinctReadPositions.router = routerOutput(
      distinctReadPositions.routes,
      distinctReadPositions.reads,
    );
    expect(() => admitNativeSolidDataOperations(distinctReadPositions)).not.toThrow();

    const exports = nativeOperations.exports.map((row, index) => {
      if (index === 0) return { ...row, modulePath: "a", exportName: "b\0c" };
      if (index === 2) return { ...row, modulePath: "a\0b", exportName: "c" };
      return row;
    });
    expect(() => admitNativeSolidDataOperations({ ...nativeOperations, exports })).not.toThrow();
  });

  it("refuses a missing query source without requiring version equality", () => {
    expectRefuse(
      {
        ...nativeOperations,
        serverReferences: nativeOperations.serverReferences.filter(
          (row) => row.transport !== "query",
        ),
      },
      "missing-query-source",
    );
    expectRefuse(
      {
        ...nativeOperations,
        queries: [
          {
            ...nativeOperations.queries[0]!,
            sourceServerReferenceId: "ref:save",
          },
        ],
      },
      "missing-query-source",
    );
  });

  it("refuses missing action, route, parent and query-use references", () => {
    expectRefuse(
      {
        ...nativeOperations,
        actions: [
          {
            ...nativeOperations.actions[0]!,
            serverReferenceId: "ref:list",
          },
        ],
      },
      "missing-action-source",
    );
    expectRefuse(
      {
        ...nativeOperations,
        actions: [
          {
            ...nativeOperations.actions[0]!,
            serverReferenceId: "ref:missing",
          },
        ],
      },
      "missing-action-source",
    );
    expectRefuse(
      {
        ...nativeOperations,
        reads: [{ ...nativeOperations.reads[0]!, queryId: "missing" }],
      },
      "missing-read-query",
    );
    expectRefuse(
      {
        ...nativeOperations,
        reads: [{ ...nativeOperations.reads[0]!, ownerRouteIds: ["/missing"] }],
      },
      "missing-route",
    );
    expectRefuse(
      {
        ...nativeOperations,
        routes: [
          nativeOperations.routes[0],
          {
            routeId: "/orphan",
            parentRouteId: "/missing",
            pathContract: "/orphan",
          },
        ],
      },
      "missing-route-parent",
    );
    expectRefuse(
      {
        ...nativeOperations,
        activeView: [{ leafRouteId: "/", queryUseSiteId: "use:missing" }],
      },
      "missing-query-use",
    );
    expectRefuse(
      {
        ...nativeOperations,
        reads: [{ ...nativeOperations.reads[0]!, queryVersion: "tasks.list.v2" }],
      },
      "version-mismatch",
    );
  });

  it("refuses route cycles and root errors", () => {
    expectRefuse(
      {
        ...nativeOperations,
        routes: [],
        reads: [],
        activeView: [],
      },
      "route-root",
    );
    expectRefuse(
      {
        ...nativeOperations,
        routes: [nativeOperations.routes[0], { routeId: "/other", pathContract: "/other" }],
      },
      "route-root",
    );
    expectRefuse(
      {
        ...nativeOperations,
        routes: [
          {
            routeId: "/",
            parentRouteId: "/",
            pathContract: "/",
            preloadSiteId: "preload:root",
          },
        ],
      },
      "route-root",
    );
    expectRefuse(
      {
        ...nativeOperations,
        routes: [
          nativeOperations.routes[0],
          { routeId: "/a", parentRouteId: "/b", pathContract: "/a" },
          { routeId: "/b", parentRouteId: "/a", pathContract: "/b" },
        ],
      },
      "route-cycle",
    );
  });

  it("gives exactly an ordinary-revalidation read no owner route and no active-view row", () => {
    const ordinary = {
      ...nativeOperations.reads[0]!,
      ownerRouteIds: [],
      settlement: "ordinary-revalidation" as const,
    };
    const admitted = admitNativeSolidDataOperations({
      ...nativeOperations,
      reads: [ordinary],
      router: routerOutput(nativeOperations.routes, [ordinary]),
      activeView: [],
    });
    expect(admitted.reads).toEqual([ordinary]);
    expect(admitted.activeView).toEqual([]);
    expectRefuse(
      {
        ...nativeOperations,
        reads: [{ ...ordinary, ownerRouteIds: nativeOperations.reads[0]!.ownerRouteIds }],
        router: routerOutput(nativeOperations.routes, [ordinary]),
        activeView: [],
      },
      "malformed-artifact",
    );
    expectRefuse(
      {
        ...nativeOperations,
        reads: [{ ...nativeOperations.reads[0]!, ownerRouteIds: [] }],
      },
      "malformed-artifact",
    );
  });

  it("refuses incomplete, extra or ordinary-revalidation active-view rows", () => {
    expectRefuse(
      {
        ...nativeOperations,
        activeView: [],
      },
      "active-view",
    );
    const ordinary = {
      ...nativeOperations.reads[0]!,
      ownerRouteIds: [],
      settlement: "ordinary-revalidation" as const,
    };
    expectRefuse(
      {
        ...nativeOperations,
        reads: [ordinary],
        router: routerOutput(nativeOperations.routes, [ordinary]),
        activeView: nativeOperations.activeView,
      },
      "active-view",
    );
    expectRefuse(
      {
        ...nativeOperations,
        router: routerOutput(
          [
            nativeOperations.routes[0]!,
            { routeId: "/child", parentRouteId: "/", pathContract: "/child" },
          ],
          nativeOperations.reads,
        ),
        routes: [
          nativeOperations.routes[0],
          { routeId: "/child", parentRouteId: "/", pathContract: "/child" },
        ],
        activeView: [],
      },
      "active-view",
    );
    const childOnly = {
      ...nativeOperations,
      routes: [
        nativeOperations.routes[0],
        { routeId: "/child", parentRouteId: "/", pathContract: "/child" },
      ],
      activeView: nativeOperations.activeView,
    };
    childOnly.router = routerOutput(childOnly.routes, childOnly.reads);
    expectRefuse(childOnly, "active-view");
  });

  it("requires only route-preload reads to carry reconstructible arguments", () => {
    const routeRead = {
      ...nativeOperations.reads[0]!,
      arguments: [
        { kind: "route-param", name: "id" },
        { kind: "literal", value: true },
      ],
    };
    expect(() =>
      admitNativeSolidDataOperations({
        ...nativeOperations,
        reads: [routeRead],
      }),
    ).not.toThrow();
    expectRefuse(
      {
        ...nativeOperations,
        reads: [{ ...routeRead, settlement: "active-key" }],
      },
      "settlement-arguments",
    );
  });

  it("admits asymmetric emitted binding rosters while refusing unknown projections", () => {
    expect(() =>
      admitNativeSolidDataOperations({
        ...nativeOperations,
        exports: nativeOperations.exports.filter((row) => row.side === "client"),
      }),
    ).not.toThrow();
    expect(() =>
      admitNativeSolidDataOperations({
        ...nativeOperations,
        exports: nativeOperations.exports.filter((row) => row.projectionId !== "action:save"),
      }),
    ).not.toThrow();
    expectRefuse(
      {
        ...nativeOperations,
        exports: [
          ...nativeOperations.exports,
          {
            modulePath: "app/ghost.tsx",
            exportName: "ghost",
            side: "client",
            projectionId: "ghost",
          },
          {
            modulePath: "app/ghost.tsx",
            exportName: "ghost",
            side: "server",
            projectionId: "ghost",
          },
        ],
      },
      "roster-disagreement",
    );
  });

  it("refuses malformed, accessor-bearing and non-finite values with one coded error", () => {
    const accessor = Object.defineProperty({}, "revision", {
      enumerable: true,
      get: () => 1,
    });
    expectRefuse(accessor, "malformed-artifact");
    expectRefuse(
      {
        ...nativeOperations,
        reads: [
          {
            ...nativeOperations.reads[0]!,
            arguments: [{ kind: "literal", value: Number.POSITIVE_INFINITY }],
          },
        ],
      },
      "malformed-artifact",
    );
    expectRefuse(
      {
        ...nativeOperations,
        queries: [
          {
            ...nativeOperations.queries[0]!,
            routerKey: String.fromCharCode(0xd800),
          },
        ],
      },
      "malformed-artifact",
    );
    // "" is Router's pathless route; an unpaired surrogate is still malformed.
    expectRefuse(
      {
        ...nativeOperations,
        routes: [
          {
            ...nativeOperations.routes[0]!,
            pathContract: String.fromCharCode(0xdc00),
          },
        ],
      },
      "malformed-artifact",
    );
  });

  it("binds exact encoded bytes to the computed ReleaseImageId", async () => {
    const bytes = encodeNativeSolidDataOperations(nativeOperations);
    const digest = nativeSolidDataOperationsEntryDigestV1(bytes);
    const imageManifest = {
      ...base,
      entries: [...base.entries, { key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY, digest }],
    };
    const imageId = await releaseImageIdOf(imageManifest);

    const bound = await bindNativeSolidDataOperations({
      operations: nativeOperations,
      imageManifest,
      releaseImageId: imageId,
    });
    expect(bound).toMatchObject({ releaseImageId: imageId });
    expect(boundNativeSolidDataOperationsOf(bound)).toBe(bound);
    expect(() => boundNativeSolidDataOperationsOf({ ...bound })).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "release-image-mismatch",
        at: "bound-artifact",
      }),
    );
    await expect(
      bindNativeSolidDataOperations({
        operations: {
          ...nativeOperations,
          reads: [{ ...nativeOperations.reads[0]!, occurrence: "other" }],
        },
        imageManifest,
        releaseImageId: imageId,
      }),
    ).rejects.toMatchObject({ reason: "image-entry-digest-mismatch" });
    const extraQuery = {
      ...nativeOperations,
      queries: [
        ...nativeOperations.queries,
        {
          queryId: "tasks.list.other",
          queryVersion: "tasks.list.other.v1",
          declarationId: "decl:list-other",
          sourceServerReferenceId: "ref:list",
          routerKey: "tasks-other",
          modulePath: "app/data.tsx",
          exportName: "listTasksOther",
        },
      ],
    };
    await expect(
      bindNativeSolidDataOperations({
        operations: { ...extraQuery, exports: closedExports(extraQuery) },
        imageManifest,
        releaseImageId: imageId,
      }),
    ).rejects.toMatchObject({ reason: "image-entry-digest-mismatch" });
    await expect(
      bindNativeSolidDataOperations({
        operations: {
          ...nativeOperations,
          optimisticMappings: [
            {
              revision: 1,
              mappingSiteId: "site:optimism:0",
              actionSiteId: "site:save-action",
              actionProjectionId: "action:save",
              operationServerReferenceId: "ref:save",
              querySiteId: "decl:list-query",
              queryServerReferenceId: "ref:list",
              queryArguments: [],
              predictions: [{ op: "remove", key: { kind: "literal", value: "one" } }],
              view: { kind: "list", key: "id" },
            },
          ],
        },
        imageManifest,
        releaseImageId: imageId,
      }),
    ).rejects.toMatchObject({ reason: "image-entry-digest-mismatch" });
  });

  it("refuses a missing entry and a mismatched image identity", async () => {
    const imageId = await releaseImageIdOf(base);
    await expect(
      bindNativeSolidDataOperations({
        operations: nativeOperations,
        imageManifest: base,
        releaseImageId: imageId,
      }),
    ).rejects.toMatchObject({ reason: "image-entry-missing" });
    await expect(
      bindNativeSolidDataOperations({
        operations: nativeOperations,
        imageManifest: base,
        releaseImageId: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ).rejects.toMatchObject({ reason: "release-image-mismatch" });
  });
});
