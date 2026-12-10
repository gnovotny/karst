import {
  canonicalDigestBytes,
  canonicalJsonBytes,
  canonicalJsonText,
  hashCanonical,
  hashCanonicalId,
} from "@karst/crypto";
import {
  asReleaseImageId,
  authoredSiteRefKey,
  nfRecordIdOf,
  nfUnitIdOf,
  validateAuthoredSiteRef,
  validateAuthoredSiteRosterRow,
  type NfRecordId,
  type NfUnitId,
} from "@karst/atlas";
import { describe, expect, it, vi } from "vitest";

import {
  NfRecordPartMissingError,
  NfUnitError,
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  decodeNfUnitV1,
  encode,
  encodeNfRecordV1,
  encodeNfRecordWithPartsV1,
  encodeNfSuccessorV1,
  encodeNfUnitV1,
  nfRecordRootRefsV1,
  nfRecordDeltaV1,
  type NfRecordV1,
  type NfSuccessorPartsV1,
  type NfUnitReason,
  type NfUnitV1,
  type NormNode,
} from "../src/index";
import { assignContentIds } from "../src/content-address";
import { rebuiltNfRecordBytesV1 } from "../src/nf-unit";

const hex = (char: string): `b3:${string}` => `b3:${char.repeat(32)}`;
const hash = (payload: Uint8Array): Uint8Array => canonicalDigestBytes(hashCanonical(payload));
const IMAGE = asReleaseImageId(hex("1"));

function moduleNode(text: string): NormNode {
  return assignContentIds(
    {
      kind: "Module",
      atoms: [],
      children: [
        {
          kind: "ExprStmt",
          atoms: [],
          children: [{ kind: "StrLit", atoms: [text], children: [] }],
        },
      ],
    },
    hash,
  );
}

const APP = moduleNode("app");

function clientUnit(overrides: Partial<NfUnitV1> = {}): NfUnitV1 {
  return {
    abi: "nf-unit/7",
    projection: "client",
    linkingAbi: "nf-application/2",
    path: "src/App.tsx",
    moduleId: APP.id,
    imports: [
      { local: "Row", imported: "Row", specifier: "./Row" },
      { local: "createSignal", imported: "createSignal", specifier: "solid-js" },
    ],
    profile: "relaxed",
    body: [0],
    exports: [{ exportName: "default", localName: "App" }],
    owned: [{ localName: "App", nodeId: hex("a"), cellKind: "definition", hoisted: true }],
    bindings: [
      { kind: "internal-cell", local: "App", to: { modulePath: "src/App.tsx", localName: "App" } },
      { kind: "external-export", local: "Row", slot: "src/App.tsx#Row" },
      {
        kind: "environment",
        local: "createSignal",
        slot: "solid-js#createSignal",
        bindingClass: "library",
      },
    ],
    environment: [
      {
        localSlot: "solid-js#createSignal",
        localName: "createSignal",
        specifier: "solid-js",
        importedName: "createSignal",
        bindingClass: "library",
      },
    ],
    initDependencies: ["src/lib.ts"],
    dynamicImports: [{ specifier: "./lib", modulePath: "src/lib.ts" }],
    crossHost: [
      {
        localSlot: "src/App.tsx#save",
        localName: "save",
        serverPartitionId: "nf",
        serverModulePath: "server/save.ts",
        serverLocalName: "save",
        entryId: "server/save.ts#save",
        call: { kind: "operation", serverReferenceId: "sr1" },
      },
      {
        localSlot: "src/App.tsx#todos",
        localName: "todos",
        serverPartitionId: "nf",
        serverModulePath: "server/todos.ts",
        serverLocalName: "todos",
        entryId: "server/todos.ts#todos",
        call: { kind: "query", queryId: "q1" },
      },
    ],
    operations: [{ serverReferenceId: "sr1", binding: { serverReferenceId: "sr1" } }],
    actions: [],
    reads: [
      {
        queryUseSiteId: "use-a",
        occurrencePath: "root.0.3",
        queryId: "q1",
        contract: { arguments: { elements: [] }, result: { kind: "string" } },
        delivery: { settlement: "ordinary-revalidation", activeLeafRouteIds: [] },
      },
      {
        queryUseSiteId: "use-b",
        occurrencePath: "root.0.2.1",
        queryId: "q1",
        contract: { arguments: { elements: [] }, result: { kind: "string" } },
        delivery: { settlement: "active-key", activeLeafRouteIds: ["route-a", "route-b"] },
      },
    ],
    queries: [
      {
        querySiteId: "qs1",
        queryId: "q1",
        queryVersion: "qv1",
        sourceServerReferenceId: "sr2",
        routerKey: "todos",
        contract: {
          arguments: { elements: [{ kind: "string" }] },
          result: { kind: "array", element: { kind: "string" } },
        },
        declarationNodeId: hex("b"),
        callNodeId: hex("c"),
        constructorSlot: "src/App.tsx#query",
        sourceLocal: "todos",
      },
    ],
    server: null,
    sites: [
      {
        kind: "statement",
        nfKind: "ExprStmt",
        ref: { container: { kind: "module", modulePath: "src/App.tsx" }, siteId: "s1" },
        sourceParent: null,
        occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
        contentId: APP.children[0]!.id as `b3:${string}`,
        span: { start: 0, end: 5 },
      },
    ],
    summary: {
      exports: [{ name: "default", bindingKind: "component", callAbi: "linked-call/1" }],
      owned: [{ localName: "App", cellKind: "definition" }],
      profile: "relaxed",
      effects: [],
    },
    ...overrides,
  };
}

const SERVER_MODULE = moduleNode("server");

function serverUnit(overrides: Partial<NfUnitV1> = {}): NfUnitV1 {
  return clientUnit({
    projection: "server",
    path: "server/save.ts",
    moduleId: SERVER_MODULE.id,
    crossHost: [],
    operations: [],
    queries: [],
    actions: [],
    reads: [],
    sites: [],
    server: {
      entries: [
        {
          entryId: "server/save.ts#save",
          exportName: "save",
          serverReferenceId: "sr1",
          operationVersion: "ov1",
        },
      ],
      routes: [
        {
          path: "save",
          handler: { partitionId: "nf", entryId: "save", id: `nf:decl:save@${SERVER_MODULE.id}` },
          // Effect rows are carried as JSON. Keys sort as bytes: "a" < "z" < U+00E9.
          envelope: {
            name: "save",
            effects: [
              {
                kind: "writes",
                subject: "todos",
                shape: { z: { type: "string" }, é: { type: "number" }, a: { type: "boolean" } },
              },
            ],
          },
          params: ["title"],
          projectionVersion: 1,
          capabilityImports: [{ local: "DB", path: ["db"] }],
          tableImports: [{ local: "todos", entity: "Todo" }],
        },
      ],
      queries: [
        {
          modulePath: "app/todos.tsx",
          exportName: "todos",
          routerKey: "todos",
          queryId: "q1",
          queryVersion: "qv1",
          declarationId: "d1",
          sourceServerReferenceId: "sr2",
          source: {
            callableId: "server/save.ts#save",
            declarationId: "d2",
            modulePath: "server/save.ts",
            exportName: "save",
          },
        },
      ],
    },
    ...overrides,
  });
}

function recordOf(units: readonly { path: string; unitId: NfUnitId }[]): NfRecordV1 {
  return {
    abi: "nf-record/6",
    projection: "client",
    partitionId: "application-client",
    linkingAbi: "nf-application/2",
    linkerAbi: "nf-linker/2",
    profile: {
      id: "unified-interpreter/v1",
      projection: "client",
      sourceOwner: "project",
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      programProfile: null,
      relaxed: {
        id: "relaxed/v10",
        projection: "client",
        interpreterAbi: "interpreter/1",
        crossing: "relaxed",
        externalCallAbi: "linked-call/1",
        liveValueAbi: "live-value/1",
        activationResources: {
          fuel: 10_000,
          allocation: 10_000,
          deadlineMs: 1_000,
          nfMetering: "deterministic",
        },
        invocationResources: {
          fuel: 100_000,
          allocation: 100_000,
          deadlineMs: 5_000,
          nfMetering: "deterministic",
        },
      },
      strict: {
        id: "bounded-nf/server-v1",
        interpreterAbi: "interpreter/1",
        workerEnvironmentAbi: "worker-environment/1",
        externalCallAbi: "linked-call/1",
        projection: "server",
        interpreterAmbientAuthority: "none",
        externalTargetTrust: "permissive-server-module",
        capabilityPolicyId: "policy/default",
        activationResources: {
          fuel: 10_000,
          allocation: 10_000,
          deadlineMs: 1_000,
          nfMetering: "deterministic",
          externalMetering: "worker-ops-ceilings-only",
        },
        invocationResources: {
          fuel: 100_000,
          allocation: 100_000,
          deadlineMs: 5_000,
          nfMetering: "disabled",
          externalMetering: "worker-ops-ceilings-only",
        },
      },
    },
    units,
    entries: [
      {
        entryId: "src/App.tsx#App",
        modulePath: "src/App.tsx",
        exportName: "App",
        callAbi: "linked-call/1",
      },
    ],
    externalTargets: [
      {
        slot: "src/App.tsx#Row",
        target: { kind: "same-image", partitionId: "esm" },
        targetModulePath: "src/Row.tsx",
        exportName: "Row",
        bindingKind: "component",
        callAbi: "linked-call/1",
      },
      {
        slot: "src/App.tsx#store",
        target: { kind: "external-image", partitionId: "esm", releaseImageId: IMAGE },
        targetModulePath: "src/state.ts",
        exportName: "store",
        bindingKind: "value",
        callAbi: "live-value/1",
      },
    ],
    partitionDependencyEdges: [{ fromPartitionId: "application-client", toPartitionId: "esm" }],
    hostBindings: [
      {
        slot: "src/App.tsx#createSignal",
        installedLibraryId: "lib:solid-js",
        specifier: "solid-js",
        exportName: "createSignal",
        profile: "relaxed",
        operation: "call",
        adapter: "relaxed-live/v1",
      },
    ],
    callGrants: [],
    initialization: ["src/App.tsx"],
    siteRosterId: hex("9"),
  };
}

const NODES = new Map([
  [APP.id, APP],
  [SERVER_MODULE.id, SERVER_MODULE],
]);
const encodeUnit = (unit: NfUnitV1): Uint8Array =>
  encodeNfUnitV1(unit, NODES.get(unit.moduleId) ?? APP);

const UNIT = clientUnit();
const UNIT_BYTES = encodeUnit(UNIT);
const UNIT_ID = nfUnitIdOf(UNIT_BYTES);
const RECORD = recordOf([{ path: UNIT.path, unitId: UNIT_ID }]);
const RECORD_BYTES = encodeNfRecordV1(RECORD);
const RECORD_PARTS = encodeNfRecordWithPartsV1(RECORD).parts;
const RECORD_ID = nfRecordIdOf(RECORD_BYTES);
const TEXT = new TextDecoder();

function refusal(run: () => unknown): NfUnitError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(NfUnitError);
    const refused = error as NfUnitError;
    expect(refused.diagnostic.code).toBe("KST_EXECUTION_UNIT_UNDECODABLE");
    expect(refused.diagnostic.fault).toBe("system");
    expect(refused.diagnostic.repair).toEqual({
      id: "report-system-fault",
      params: { reason: refused.diagnostic.reason, field: refused.diagnostic.field },
    });
    return refused;
  }
  throw new Error("expected a KST_EXECUTION_UNIT_UNDECODABLE refusal");
}

function reason(run: () => unknown, expected: NfUnitReason, field?: string): void {
  const refused = refusal(run);
  expect(refused.diagnostic.reason).toBe(expected);
  if (field !== undefined) expect(refused.diagnostic.field).toBe(field);
}

/** The canonical JSON bytes of `value` after `mutate` edits a parsed copy. */
function mutated<T>(bytes: Uint8Array, mutate: (value: any) => void): object {
  const value = JSON.parse(TEXT.decode(bytes)) as T;
  mutate(value);
  return value as object;
}

describe("NF unit codec", () => {
  it("round-trips a client and a server unit and decodes the module once", () => {
    for (const unit of [UNIT, serverUnit()]) {
      const bytes = encodeUnit(unit);
      const decoded = decodeNfUnitV1(bytes, { verify: "stored" });
      expect(decoded.unit).toEqual(unit);
      expect(decoded.node.id).toBe(unit.moduleId);
      expect(decoded.node.kind).toBe("Module");
    }
  });

  it("writes site rows in wire form and rebuilds the rest from the module NF", () => {
    expect((JSON.parse(TEXT.decode(UNIT_BYTES)) as { sites: unknown }).sites).toEqual([
      [1, 1, null, [0], 0, 5],
    ]);
    // A row the module NF does not imply is refused, never sent as another row.
    const row = UNIT.sites[0]!;
    reason(
      () => encodeUnit(clientUnit({ sites: [{ ...row, contentId: hex("d") }] })),
      "malformed",
      "sites[0]",
    );
    reason(
      () =>
        encodeUnit(
          clientUnit({
            sites: [
              { ...row, occurrencePath: [{ ...row.occurrencePath[0]!, parentKind: "Block" }] },
            ],
          }),
        ),
      "malformed",
      "sites[0]",
    );
    reason(
      () =>
        encodeUnit(
          clientUnit({
            sites: [
              {
                ...row,
                ref: { ...row.ref, container: { kind: "module", modulePath: "src/other.tsx" } },
              },
            ],
          }),
        ),
      "malformed",
      "sites[0].ref.container",
    );
    reason(() => encodeNfUnitV1(UNIT, SERVER_MODULE), "id-mismatch", "moduleId");
    // Site rows are client facts: a server unit's value is its wire value.
    reason(() => encodeUnit(serverUnit({ sites: UNIT.sites })), "malformed", "sites");
  });

  it("decodes site rows as frozen roster snapshots equal to the encoded rows, without re-validating them", () => {
    const [row] = decodeNfUnitV1(UNIT_BYTES, { verify: "issuer" }).unit.sites;
    expect(canonicalJsonText(row)).toBe(canonicalJsonText(UNIT.sites[0]));
    expect(
      Object.isFrozen(row) &&
        Object.isFrozen(row!.ref) &&
        Object.isFrozen(row!.span) &&
        Object.isFrozen(row!.occurrencePath),
    ).toBe(true);
    // Adopted: the validator returns the row itself and ref keys read the cached encoding.
    expect(validateAuthoredSiteRosterRow(row)).toBe(row);
    expect(validateAuthoredSiteRef(row!.ref)).toBe(row!.ref);
    expect(authoredSiteRefKey(row!.ref)).toBe(authoredSiteRefKey(UNIT.sites[0]!.ref));
  });

  it("carries an operation's module-scope record name, which is part of the unit id", () => {
    const named = clientUnit({
      operations: [
        { serverReferenceId: "sr1", recordName: "save", binding: { serverReferenceId: "sr1" } },
      ],
    });
    const bytes = encodeUnit(named);
    expect(decodeNfUnitV1(bytes, { verify: "stored" }).unit.operations).toEqual(named.operations);
    expect(nfUnitIdOf(bytes)).not.toBe(UNIT_ID);
    // Absent, never empty: an unnamed operation has no `recordName` key.
    expect(TEXT.decode(UNIT_BYTES)).not.toContain("recordName");
    reason(
      () =>
        decodeNfUnitV1(
          mutated(bytes, (v) => {
            v.operations[0].recordName = "";
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "operations[0].recordName",
    );
    reason(
      () =>
        decodeNfUnitV1(
          mutated(bytes, (v) => {
            v.operations[0].recordName = 7;
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "operations[0].recordName",
    );
  });

  it("has one byte form: encoding, id preimage and re-encoding a parsed unit are the same bytes", () => {
    const parsed = JSON.parse(TEXT.decode(UNIT_BYTES)) as object;
    const reencoded = encodeUnit(decodeNfUnitV1(parsed, { verify: "issuer" }).unit);
    expect(reencoded).toEqual(UNIT_BYTES);
    expect(canonicalJsonBytes(parsed)).toEqual(UNIT_BYTES);
    expect(nfUnitIdOf(reencoded)).toBe(UNIT_ID);
    expect(TEXT.decode(UNIT_BYTES)).toBe(canonicalJsonText(parsed));
  });

  it("writes the module node as its wire module and decodes it to the node, which the unit value does not hold", () => {
    const parsed = JSON.parse(TEXT.decode(UNIT_BYTES)) as { module: object };
    expect(parsed.module).toEqual(JSON.parse(JSON.stringify(encode(APP))));
    const decoded = decodeNfUnitV1(parsed, { verify: "issuer" });
    expect(Object.hasOwn(decoded.unit, "module")).toBe(false);
    expect(decoded.node.id).toBe(APP.id);
  });

  it("writes keys in bytewise order, ASCII before a non-ASCII key", () => {
    const text = TEXT.decode(encodeUnit(serverUnit()));
    const top = Object.keys(JSON.parse(text) as object);
    expect(top).toEqual([...top].sort());
    expect(text.indexOf('"a":{"type":"boolean"}')).toBeLessThan(
      text.indexOf('"z":{"type":"string"}'),
    );
    expect(text.indexOf('"z":{"type":"string"}')).toBeLessThan(
      text.indexOf('"é":{"type":"number"}'),
    );
  });

  it("gives equal inputs equal ids whatever order keyed rows arrive in", () => {
    const reordered = clientUnit({
      imports: [...UNIT.imports].reverse(),
      crossHost: [...UNIT.crossHost].reverse(),
      environment: [...UNIT.environment].reverse(),
    });
    expect(nfUnitIdOf(encodeUnit(reordered))).toBe(UNIT_ID);
    expect(nfUnitIdOf(encodeUnit(clientUnit({ initDependencies: ["src/other.ts"] })))).not.toBe(
      UNIT_ID,
    );
  });

  it("refuses noncanonical bytes when read from storage and accepts them from the issuer", () => {
    const pretty = new TextEncoder().encode(
      JSON.stringify(JSON.parse(TEXT.decode(UNIT_BYTES)), null, 2),
    );
    reason(() => decodeNfUnitV1(pretty, { verify: "stored" }), "noncanonical", "unit");
    expect(decodeNfUnitV1(pretty, { verify: "issuer" }).unit).toEqual(UNIT);

    const keysReversed = JSON.stringify(
      Object.fromEntries(Object.entries(JSON.parse(TEXT.decode(UNIT_BYTES)) as object).reverse()),
    );
    reason(() => decodeNfUnitV1(keysReversed, { verify: "stored" }), "noncanonical");
    expect(decodeNfUnitV1(keysReversed, { verify: "issuer" }).unit).toEqual(UNIT);
    expect(decodeNfUnitV1(UNIT_BYTES, { verify: "stored" }).unit).toEqual(UNIT);
  });

  it("refuses rows out of canonical order in either mode", () => {
    const unsorted = mutated(UNIT_BYTES, (v) => v.imports.reverse());
    reason(() => decodeNfUnitV1(unsorted, { verify: "issuer" }), "noncanonical", "imports");
    const duplicate = mutated(UNIT_BYTES, (v) => v.exports.push({ ...v.exports[0] }));
    reason(() => decodeNfUnitV1(duplicate, { verify: "issuer" }), "noncanonical", "exports");
    const body = mutated(UNIT_BYTES, (v) => {
      v.body = [0, 0];
    });
    reason(() => decodeNfUnitV1(body, { verify: "issuer" }), "noncanonical", "body");
  });

  it("refuses malformed units with KST_EXECUTION_UNIT_UNDECODABLE and the offending field", () => {
    const cases: readonly [(v: any) => void, string][] = [
      [
        (v) => {
          v.extra = 1;
        },
        "unit.extra",
      ],
      [
        (v) => {
          delete v.summary;
        },
        "unit.summary",
      ],
      [
        (v) => {
          v.path = "/abs.ts";
        },
        "path",
      ],
      [
        (v) => {
          v.profile = "loose";
        },
        "profile",
      ],
      [
        (v) => {
          v.body = ["0"];
        },
        "body[0]",
      ],
      [
        (v) => {
          v.owned[0].hoisted = "yes";
        },
        "owned[0].hoisted",
      ],
      [
        (v) => {
          v.bindings[0].kind = "alias";
        },
        "bindings[0].kind",
      ],
      [
        (v) => {
          v.bindings[1].to = 1;
        },
        "bindings[1].to",
      ],
      [
        (v) => {
          v.crossHost[0].call.serverReferenceId = "missing";
        },
        "crossHost[0].call.serverReferenceId",
      ],
      [
        (v) => {
          v.queries[0].contract.result = { x: undefined };
        },
        "queries[0].contract.result.x",
      ],
      [
        (v) => {
          v.sites[0][5] = -1;
        },
        "sites[0]",
      ],
      // Wire site rows: a kind code, a child index the module lacks, a full row.
      [
        (v) => {
          v.sites[0][0] = 4;
        },
        "sites[0]",
      ],
      [
        (v) => {
          v.sites[0][3] = [0, 0, 0];
        },
        "sites[0]",
      ],
      [
        (v) => {
          v.sites[0] = UNIT.sites[0];
        },
        "sites[0]",
      ],
      [
        (v) => {
          v.server = { entries: [], routes: [], queries: [] };
        },
        "server",
      ],
      [
        (v) => {
          v.module = 3;
        },
        "module",
      ],
      [
        (v) => {
          v.module.nodes = "no";
        },
        "module",
      ],
      [
        (v) => {
          v.moduleId = "not-an-id";
        },
        "moduleId",
      ],
    ];
    for (const [edit, field] of cases) {
      reason(
        () => decodeNfUnitV1(mutated(UNIT_BYTES, edit), { verify: "issuer" }),
        "malformed",
        field,
      );
    }
    reason(() => decodeNfUnitV1("{not json", { verify: "issuer" }), "malformed", "unit");
    reason(
      () => decodeNfUnitV1(new Uint8Array([0xff, 0xfe]), { verify: "stored" }),
      "malformed",
      "unit",
    );
    reason(() => decodeNfUnitV1("[]", { verify: "issuer" }), "malformed", "unit");
    // A server unit may not carry client rows, and a body index must name a module statement.
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.body = [5];
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "body[0]",
    );
    reason(() => encodeUnit(serverUnit({ operations: UNIT.operations })), "malformed", "server");
    // A server query row belongs to its source entry's unit.
    const foreignSource = serverUnit();
    const [query] = foreignSource.server!.queries;
    reason(
      () =>
        encodeUnit({
          ...foreignSource,
          server: {
            ...foreignSource.server!,
            queries: [{ ...query!, source: { ...query!.source, modulePath: "server/todos.ts" } }],
          },
        }),
      "malformed",
      "server.queries[0].source",
    );
    reason(() => encodeUnit({ ...UNIT, summary: undefined } as never), "malformed");
  });

  describe("interface summary", () => {
    const SERVER_SUMMARY = {
      exports: [
        { name: "load", bindingKind: "callable", callAbi: "linked-call/1" },
        {
          name: "save",
          bindingKind: "callable",
          callAbi: "linked-call/1",
          asyncServerRoot: true,
        },
        { name: "total", bindingKind: "value", callAbi: "live-value/1" },
      ],
      owned: [
        { localName: "load", cellKind: "definition" },
        { localName: "save", cellKind: "definition" },
        { localName: "total", cellKind: "state" },
      ],
      profile: "strict",
      effects: [
        { name: "load", signature: { effects: [{ kind: "reads", subject: "todos" }] } },
        { name: "save", signature: { effects: [{ kind: "writes", subject: "todos" }] } },
      ],
    } as const;
    const summarized = (summary: object = SERVER_SUMMARY) =>
      serverUnit({
        profile: "strict",
        exports: [
          { exportName: "load", localName: "load" },
          { exportName: "save", localName: "save" },
          { exportName: "total", localName: "total" },
        ],
        owned: [
          { localName: "load", nodeId: hex("a"), cellKind: "definition", hoisted: true },
          { localName: "save", nodeId: hex("b"), cellKind: "definition", hoisted: true },
          { localName: "total", nodeId: hex("c"), cellKind: "state", hoisted: false },
        ],
        summary: summary as NfUnitV1["summary"],
      });
    const bytes = encodeUnit(summarized());

    it("round-trips binding kinds, the async-server-root flag, the profile and effects", () => {
      expect(decodeNfUnitV1(bytes, { verify: "stored" }).unit.summary).toEqual(SERVER_SUMMARY);
      // Absent, never false: only `save` carries the flag.
      expect(TEXT.decode(bytes).match(/asyncServerRoot/gu)).toHaveLength(1);
      const reordered = {
        ...SERVER_SUMMARY,
        exports: [...SERVER_SUMMARY.exports].reverse(),
        effects: [...SERVER_SUMMARY.effects].reverse(),
      };
      expect(encodeUnit(summarized(reordered))).toEqual(bytes);
      // Every summary field is part of the unit id.
      const changed = { ...SERVER_SUMMARY, effects: [SERVER_SUMMARY.effects[0]] };
      expect(nfUnitIdOf(encodeUnit(summarized(changed)))).not.toBe(nfUnitIdOf(bytes));
    });

    it("refuses a summary that disagrees with its unit or with itself", () => {
      const cases: readonly [(v: any) => void, NfUnitReason, string][] = [
        [
          (v) => {
            v.summary.exports[0].name = "lead";
          },
          "malformed",
          "summary.exports",
        ],
        [
          (v) => {
            v.summary.exports.pop();
          },
          "malformed",
          "summary.exports",
        ],
        [
          (v) => {
            v.summary.owned[2].cellKind = "definition";
          },
          "malformed",
          "summary.owned",
        ],
        [
          (v) => {
            v.summary.profile = "relaxed";
          },
          "malformed",
          "summary.profile",
        ],
        [
          (v) => {
            v.summary.effects[0].name = "aaa";
          },
          "malformed",
          "summary.effects[0].name",
        ],
        [
          (v) => {
            v.summary.effects.reverse();
          },
          "noncanonical",
          "summary.effects",
        ],
        [
          (v) => {
            v.summary.effects[0].signature = { x: undefined };
          },
          "malformed",
          "summary.effects[0].signature.x",
        ],
        [
          (v) => {
            v.summary.exports[1].asyncServerRoot = false;
          },
          "malformed",
          "summary.exports[1].asyncServerRoot",
        ],
        [
          (v) => {
            v.summary.exports[2].asyncServerRoot = true;
          },
          "malformed",
          "summary.exports[2].asyncServerRoot",
        ],
        [
          (v) => {
            v.summary.exports[2].callAbi = "linked-call/1";
          },
          "malformed",
          "summary.exports[2].callAbi",
        ],
        [
          (v) => {
            v.summary.exports[0].callAbi = "live-value/1";
          },
          "malformed",
          "summary.exports[0].callAbi",
        ],
        [
          (v) => {
            delete v.summary.effects;
          },
          "malformed",
          "summary.effects",
        ],
        [
          (v) => {
            delete v.summary.profile;
          },
          "malformed",
          "summary.profile",
        ],
      ];
      for (const [edit, expected, field] of cases) {
        reason(() => decodeNfUnitV1(mutated(bytes, edit), { verify: "issuer" }), expected, field);
      }
      // The client projection has no effective signatures.
      reason(
        () =>
          encodeUnit(
            clientUnit({
              summary: { ...UNIT.summary, effects: [{ name: "default", signature: {} }] },
            }),
          ),
        "malformed",
        "summary.effects",
      );
    });
  });

  it("refuses a malformed, unordered or server-projection read row", () => {
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.reads[0].occurrencePath = "root";
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "reads[0].occurrencePath",
    );
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.reads[0].delivery.settlement = "route-preload";
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "reads[0].delivery.settlement",
    );
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.reads.reverse();
          }),
          { verify: "issuer" },
        ),
      "noncanonical",
      "reads",
    );
    expect(() => encodeUnit(serverUnit({ reads: UNIT.reads }))).toThrow(NfUnitError);
  });

  it("keeps import() rows by specifier and refuses them out of order or unpathed", () => {
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.dynamicImports = [
              { specifier: "./z", modulePath: "src/z.ts" },
              { specifier: "./a", modulePath: "src/a.ts" },
            ];
          }),
          { verify: "issuer" },
        ),
      "noncanonical",
      "dynamicImports",
    );
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.dynamicImports[0].modulePath = "../outside.ts";
          }),
          { verify: "issuer" },
        ),
      "malformed",
    );
  });

  it("refuses an unsupported unit ABI or wire version", () => {
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.abi = "nf-unit/8";
            v.surprise = true;
          }),
          { verify: "issuer" },
        ),
      "unsupported-abi",
      "unit.abi",
    );
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.module.nfWireVersion = 12;
          }),
          { verify: "issuer" },
        ),
      "unsupported-abi",
      "module.nfWireVersion",
    );
  });

  it("refuses a moduleId that is not the decoded module's id", () => {
    reason(
      () =>
        decodeNfUnitV1(
          mutated(UNIT_BYTES, (v) => {
            v.moduleId = hex("0");
          }),
          { verify: "issuer" },
        ),
      "id-mismatch",
      "moduleId",
    );
  });
});

describe("NF NF record codec", () => {
  it("round-trips, has one byte form and gives equal inputs equal ids", () => {
    const decoded = decodeNfRecordV1(RECORD_BYTES, { verify: "stored" }, RECORD_PARTS);
    expect(decoded).toEqual(RECORD);
    expect(encodeNfRecordV1(decoded)).toEqual(RECORD_BYTES);
    expect(canonicalJsonBytes(JSON.parse(TEXT.decode(RECORD_BYTES)))).toEqual(RECORD_BYTES);
    const reordered = { ...RECORD, externalTargets: [...RECORD.externalTargets].reverse() };
    expect(nfRecordIdOf(encodeNfRecordV1(reordered))).toBe(RECORD_ID);
    expect(nfRecordIdOf(RECORD_BYTES)).not.toBe(nfUnitIdOf(RECORD_BYTES));
  });

  it("carries no external artifact digest", () => {
    const text = TEXT.decode(RECORD_BYTES);
    expect(text).not.toContain("artifactDigest");
    expect(TEXT.decode(UNIT_BYTES)).not.toContain("artifactDigest");
  });

  it("refuses noncanonical stored bytes, accepting them from the issuer", () => {
    const pretty = JSON.stringify(JSON.parse(TEXT.decode(RECORD_BYTES)), null, 1);
    reason(
      () => decodeNfRecordV1(pretty, { verify: "stored" }, RECORD_PARTS),
      "noncanonical",
      "record",
    );
    expect(decodeNfRecordV1(pretty, { verify: "issuer" }, RECORD_PARTS)).toEqual(RECORD);
  });

  it("refuses malformed, unsupported-abi and inconsistent records", () => {
    const cases: readonly [(v: any) => void, NfUnitReason, string][] = [
      [
        (v) => {
          v.extra = 1;
        },
        "malformed",
        "record.extra",
      ],
      [
        (v) => {
          v.units[0].unitId = "x";
        },
        "malformed",
        "record.units[0].unitId",
      ],
      [
        (v) => {
          v.profile.projection = "server";
        },
        "malformed",
        "record.profile.projection",
      ],
      [
        (v) => {
          v.entries[0].modulePath = "src/Other.tsx";
        },
        "malformed",
        "record.entries[0].modulePath",
      ],
      [
        (v) => {
          v.initialization = ["src/App.tsx", "src/App.tsx"];
        },
        "noncanonical",
        "record.initialization",
      ],
      [
        (v) => {
          v.externalTargets.reverse();
        },
        "noncanonical",
        "record.externalTargets",
      ],
      [
        (v) => {
          v.externalTargets[1].target.releaseImageId = "b3:short";
        },
        "malformed",
        "record.externalTargets[1].target.releaseImageId",
      ],
      [
        (v) => {
          v.siteRosterId = 7;
        },
        "malformed",
        "record.siteRosterId",
      ],
      [
        // The project's default commit mode is a server record's field only.
        (v) => {
          v.commit = "autocommit";
        },
        "malformed",
        "record.commit",
      ],
      [
        // A client record's attachment hooks flag is present only when on.
        (v) => {
          v.attachmentHooks = false;
        },
        "malformed",
        "record.attachmentHooks",
      ],
      [
        (v) => {
          v.linkerAbi = "nf-linker/3";
        },
        "unsupported-abi",
        "record.linkerAbi",
      ],
      [
        (v) => {
          v.abi = "nf-record/7";
          v.extra = 1;
        },
        "unsupported-abi",
        "record.abi",
      ],
      [
        (v) => {
          v.profile.relaxed.id = "relaxed/v9";
        },
        "unsupported-abi",
        "record.profile.relaxed.id",
      ],
    ];
    for (const [edit, expected, field] of cases) {
      reason(
        () => decodeNfRecordV1(mutated(RECORD_BYTES, edit), { verify: "issuer" }, RECORD_PARTS),
        expected,
        field,
      );
    }
  });

  // Each module's host-binding rows are a part the root names by content id.
  const binding = (slot: string, exportName: string) => ({
    slot,
    installedLibraryId: "lib:solid-js",
    specifier: "solid-js",
    exportName,
    profile: "relaxed" as const,
    operation: "call" as const,
    adapter: "relaxed-live/v1" as const,
  });
  const TWO = {
    ...RECORD,
    units: [
      { path: "src/App.tsx", unitId: UNIT_ID },
      { path: "src/Row.tsx", unitId: hex("4") as NfUnitId },
    ],
    initialization: ["src/App.tsx", "src/Row.tsx"],
    hostBindings: [
      binding("src/Row.tsx#createMemo", "createMemo"),
      binding("src/App.tsx#createSignal", "createSignal"),
      binding("src/App.tsx#createEffect", "createEffect"),
    ],
  } satisfies NfRecordV1;

  it("stores host bindings as one content-addressed part per module and expands them", () => {
    const encoded = encodeNfRecordWithPartsV1(TWO);
    const refs = nfRecordRootRefsV1(encoded.bytes, { verify: "stored" }).bindingParts;
    expect(refs.map((ref) => ref.path)).toEqual(["src/App.tsx", "src/Row.tsx"]);
    expect([...encoded.parts.keys()]).toEqual(refs.map((ref) => ref.partId));
    expect(TEXT.decode(encoded.bytes)).not.toContain("hostBindings");
    for (const [id, bytes] of encoded.parts) {
      expect(hashCanonicalId("b3:", bytes)).toBe(id);
      expect(JSON.parse(TEXT.decode(bytes))).toMatchObject({ domain: "nf-record-bindings/1" });
    }
    // Expanding the split value gives the record; re-encoding gives the same bytes.
    const decoded = decodeNfRecordV1(encoded.bytes, { verify: "stored" }, encoded.parts);
    expect({ ...decoded, hostBindings: [] }).toEqual({ ...TWO, hostBindings: [] });
    expect(decoded.hostBindings.map((row) => row.slot)).toEqual([
      "src/App.tsx#createEffect",
      "src/App.tsx#createSignal",
      "src/Row.tsx#createMemo",
    ]);
    expect(encodeNfRecordV1(decoded)).toEqual(encoded.bytes);
    // A changed binding of one module rewrites that module's part only, and the record id.
    const edited = encodeNfRecordWithPartsV1({
      ...TWO,
      hostBindings: [...TWO.hostBindings, binding("src/Row.tsx#onCleanup", "onCleanup")],
    });
    const fresh = [...edited.parts.keys()].filter((id) => !encoded.parts.has(id));
    expect(fresh).toHaveLength(1);
    expect(nfRecordRootRefsV1(edited.bytes, { verify: "stored" }).bindingParts[1]!.partId).toBe(
      fresh[0],
    );
    expect(edited.parts.get(refs[0]!.partId)).toEqual(encoded.parts.get(refs[0]!.partId));
    expect(nfRecordIdOf(edited.bytes)).not.toBe(nfRecordIdOf(encoded.bytes));
    // A unit edit (another roster id) rewrites no part.
    const unitEdit = encodeNfRecordWithPartsV1({
      ...TWO,
      units: [TWO.units[0]!, { path: "src/Row.tsx", unitId: hex("5") as NfUnitId }],
    });
    expect([...unitEdit.parts.keys()]).toEqual([...encoded.parts.keys()]);
  });

  it("keeps an encoding only for a deeply frozen record, so a mutated record encodes anew", () => {
    const mutable = { ...TWO, hostBindings: [...TWO.hostBindings] };
    const first = encodeNfRecordWithPartsV1(mutable);
    mutable.hostBindings.push(binding("src/Row.tsx#onCleanup", "onCleanup"));
    const second = encodeNfRecordWithPartsV1(mutable);
    expect(nfRecordIdOf(second.bytes)).not.toBe(nfRecordIdOf(first.bytes));
    const frozen = structuredClone(TWO) as NfRecordV1;
    const freeze = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    };
    freeze(frozen);
    expect(encodeNfRecordWithPartsV1(frozen)).toBe(encodeNfRecordWithPartsV1(frozen));
  });

  it("refuses a missing, substituted, misplaced or noncanonical part", () => {
    const encoded = encodeNfRecordWithPartsV1(TWO);
    const [app, row] = [...encoded.parts.keys()];
    const without = new Map(encoded.parts);
    without.delete(row!);
    expect(() => decodeNfRecordV1(encoded.bytes, { verify: "stored" }, without)).toThrow(
      NfRecordPartMissingError,
    );
    expect(() => decodeNfRecordV1(encoded.bytes, { verify: "stored" })).toThrow(
      NfRecordPartMissingError,
    );
    // Another part's bytes under this id: stored verification hashes each part.
    const swapped = new Map([
      [app!, encoded.parts.get(row!)!],
      [row!, encoded.parts.get(app!)!],
    ]);
    reason(
      () => decodeNfRecordV1(encoded.bytes, { verify: "stored" }, swapped),
      "id-mismatch",
      "record.bindingParts[0].partId",
    );
    // Issuer bytes are not hashed, but a part names its module: Row's rows under App's ref refuse.
    reason(
      () => decodeNfRecordV1(encoded.bytes, { verify: "issuer" }, swapped),
      "malformed",
      "record.bindingParts[0].modulePath",
    );
    const partValue = (id: string) => JSON.parse(TEXT.decode(encoded.parts.get(id as never)!));
    const misplaced = partValue(app!);
    misplaced.rows.push(binding("src/Row.tsx#z", "z"));
    reason(
      () =>
        decodeNfRecordV1(
          encoded.bytes,
          { verify: "issuer" },
          new Map([...encoded.parts, [app!, misplaced]]),
        ),
      "malformed",
      "record.bindingParts[0].rows",
    );
    const reordered = partValue(app!);
    reordered.rows.reverse();
    reason(
      () =>
        decodeNfRecordV1(
          encoded.bytes,
          { verify: "issuer" },
          new Map([...encoded.parts, [app!, reordered]]),
        ),
      "noncanonical",
      "record.bindingParts[0].rows",
    );
    const empty = partValue(app!);
    empty.rows = [];
    reason(
      () =>
        decodeNfRecordV1(
          encoded.bytes,
          { verify: "issuer" },
          new Map([...encoded.parts, [app!, empty]]),
        ),
      "malformed",
      "record.bindingParts[0].rows",
    );
    reason(
      () =>
        decodeNfRecordV1(
          mutated(encoded.bytes, (value) => value.bindingParts.reverse()),
          { verify: "issuer" },
          encoded.parts,
        ),
      "noncanonical",
      "record.bindingParts",
    );
  });
});

describe("NF successor codec", () => {
  const BINDING = { kind: "release", revision: { versionId: hex("7") } } as const;

  function parts(overrides: Partial<NfSuccessorPartsV1> = {}): NfSuccessorPartsV1 {
    return {
      abi: "nf-successor/6",
      projection: "client",
      basis: hex("8") as NfRecordId,
      record: { id: RECORD_ID, bytes: RECORD_BYTES, parts: RECORD_PARTS },
      units: [{ id: UNIT_ID, bytes: UNIT_BYTES }],
      correspondence: {
        previous: hex("8") as NfRecordId,
        next: RECORD_ID,
        step: "accepted",
        breaks: [{ scope: "module", path: "src/App.tsx", name: "count" }],
      },
      binding: BINDING,
      ...overrides,
    };
  }

  it("splices retained bytes into canonical JSON and decodes both members once", () => {
    const bytes = encodeNfSuccessorV1(parts());
    const text = TEXT.decode(bytes);
    expect(text).toBe(canonicalJsonText(JSON.parse(text)));
    expect(text).toContain(TEXT.decode(UNIT_BYTES));
    expect(text).toContain(TEXT.decode(RECORD_BYTES));
    for (const verify of ["stored", "issuer"] as const) {
      const decoded = decodeNfSuccessorV1(bytes, { verify });
      expect(decoded.record).toEqual({ id: RECORD_ID, value: RECORD });
      expect(decoded.units).toHaveLength(1);
      expect(decoded.units[0]!.id).toBe(UNIT_ID);
      expect(decoded.units[0]!.unit).toEqual(UNIT);
      expect(decoded.units[0]!.node.id).toBe(APP.id);
      expect(decoded.binding).toEqual(BINDING);
      expect(decoded.correspondence?.breaks).toEqual([
        { scope: "module", path: "src/App.tsx", name: "count" },
      ]);
    }
    // The parsed message is accepted as is.
    expect(decodeNfSuccessorV1(JSON.parse(text) as object, { verify: "issuer" }).record.id).toBe(
      RECORD_ID,
    );
  });

  it("carries every exchange binding and a null basis with no correspondence", () => {
    const program = {
      kind: "program-client",
      programRevisionId: `mpr1_b3:${"c".repeat(32)}`,
      predecessorProgramRevisionId: null,
      clientReleaseImageId: IMAGE,
      acceptedSelector: {
        acceptedRevisionId: `apr2_b3:${"d".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"e".repeat(32)}`,
      },
      activationId: "0b8e7c52-5b9a-4b6e-9a5e-0d1c2e3f4a5b",
      querySources: [],
      stream: { streamId: "s1", seq: 3 },
    } as const;
    const server = {
      kind: "server",
      sourceReleaseImageId: IMAGE,
      acceptedSelector: program.acceptedSelector,
      program: {
        programRevisionId: program.programRevisionId,
        activationId: program.activationId,
        querySources: [],
      },
    } as const;
    const preview = {
      kind: "preview",
      epoch: "e1",
      callId: "ati1_b3:x",
      release: { versionId: hex("7") },
    } as const;
    for (const binding of [program, server, preview]) {
      const bytes = encodeNfSuccessorV1(parts({ basis: null, correspondence: null, binding }));
      expect(decodeNfSuccessorV1(bytes, { verify: "stored" }).binding).toEqual(binding);
    }
  });

  it("binds partial projection status to application and program preview messages", () => {
    const partialProjectionId = `pcp1_b3:${"a".repeat(32)}`;
    const application = {
      kind: "preview",
      epoch: "e1",
      callId: "call",
      release: {},
      partialProjectionId,
    } as const;
    const program = {
      kind: "program-client",
      programRevisionId: `mpr1_b3:${"c".repeat(32)}`,
      predecessorProgramRevisionId: null,
      clientReleaseImageId: IMAGE,
      acceptedSelector: {
        acceptedRevisionId: `apr2_b3:${"d".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"e".repeat(32)}`,
      },
      activationId: "0b8e7c52-5b9a-4b6e-9a5e-0d1c2e3f4a5b",
      querySources: [],
      stream: { streamId: "stream", seq: 1, partialProjectionId },
    } as const;
    for (const binding of [application, program]) {
      const bytes = encodeNfSuccessorV1(parts({ binding }));
      expect(decodeNfSuccessorV1(bytes, { verify: "issuer" }).binding).toEqual(binding);
      reason(
        () =>
          decodeNfSuccessorV1(
            mutated(bytes, (value) => {
              (value.binding.kind === "preview"
                ? value.binding
                : value.binding.stream
              ).partialProjectionId = "invalid";
            }),
            { verify: "issuer" },
          ),
        "malformed",
      );
    }
  });

  it("refuses wrong ids only under stored verification", () => {
    const wrongUnit = encodeNfSuccessorV1(
      parts({ units: [{ id: UNIT_ID, bytes: encodeUnit(clientUnit({ initDependencies: [] })) }] }),
    );
    reason(
      () => decodeNfSuccessorV1(wrongUnit, { verify: "stored" }),
      "id-mismatch",
      "units[0].id",
    );
    expect(decodeNfSuccessorV1(wrongUnit, { verify: "issuer" }).units[0]!.id).toBe(UNIT_ID);
    const wrongRecord = encodeNfSuccessorV1(
      parts({
        record: { id: hex("5") as NfRecordId, bytes: RECORD_BYTES, parts: RECORD_PARTS },
        correspondence: null,
      }),
    );
    reason(
      () => decodeNfSuccessorV1(wrongRecord, { verify: "stored" }),
      "id-mismatch",
      "record.id",
    );
    expect(decodeNfSuccessorV1(wrongRecord, { verify: "issuer" }).record.id).toBe(hex("5"));
  });

  it("carries the record as its delta from the basis record, checked against the record id", () => {
    const BASIS = recordOf([
      { path: UNIT.path, unitId: hex("3") as NfUnitId },
      { path: "src/old.tsx", unitId: hex("2") as NfUnitId },
    ]);
    const basis = { ...BASIS, siteRosterId: hex("8") };
    const basisId = nfRecordIdOf(encodeNfRecordV1(basis));
    const delta = nfRecordDeltaV1(basis, RECORD);
    expect(delta).toEqual({
      set: { siteRosterId: hex("9") },
      put: { units: [{ path: UNIT.path, unitId: UNIT_ID }] },
      drop: { units: [["src/old.tsx"]] },
    });
    const bytes = encodeNfSuccessorV1(
      parts({ basis: basisId, record: { id: RECORD_ID, delta }, correspondence: null }),
    );
    expect(TEXT.decode(bytes)).not.toContain(TEXT.decode(RECORD_BYTES));
    const held = (id: NfRecordId) => (id === basisId ? basis : undefined);
    for (const verify of ["stored", "issuer"] as const) {
      expect(decodeNfSuccessorV1(bytes, { verify }, held).record).toEqual({
        id: RECORD_ID,
        value: RECORD,
      });
    }
    // No held basis, the wrong basis record, a key the basis lacks, a delta against no basis.
    reason(() => decodeNfSuccessorV1(bytes, { verify: "issuer" }), "malformed", "record.delta");
    reason(
      () => decodeNfSuccessorV1(bytes, { verify: "issuer" }, () => undefined),
      "malformed",
      "basis",
    );
    reason(
      () =>
        decodeNfSuccessorV1(bytes, { verify: "issuer" }, () => ({
          ...basis,
          partitionId: "other",
        })),
      "id-mismatch",
      "record.delta",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          mutated(bytes, (v) => {
            v.record.delta.drop.units = [["src/none.tsx"]];
          }),
          { verify: "issuer" },
          held,
        ),
      "malformed",
      "record.delta.drop.units[0]",
    );
    reason(
      () =>
        encodeNfSuccessorV1(
          parts({ basis: null, record: { id: RECORD_ID, delta }, correspondence: null }),
        ),
      "malformed",
      "record.delta",
    );
  });

  // Encoding keeps a record's rows and their texts; a decode keeps none. A rebuild from a decoded
  // basis validates and encodes every row once, and the next rebuild from it only the changed rows.
  it("encodes only changed rows from the second rebuild of a decoded basis", () => {
    const units = Array.from({ length: 64 }, (_, at) => ({
      // The fixture's entry names src/App.tsx.
      path: at === 0 ? "src/App.tsx" : `src/m${String(at).padStart(2, "0")}.tsx`,
      unitId: hex(at % 2 === 0 ? "a" : "b") as NfUnitId,
    }));
    const stored = encodeNfRecordWithPartsV1(recordOf(units));
    const decoded = decodeNfRecordV1(stored.bytes, { verify: "stored" }, stored.parts);
    // A successor holding its basis's rows, with the unit at `at` changed to `id`.
    const rebuild = (basis: NfRecordV1, at: number, id: string) => {
      const next: NfRecordV1 = {
        ...basis,
        units: basis.units.map((row, index) =>
          index === at ? { ...row, unitId: hex(id) as NfUnitId } : row,
        ),
      };
      const rebuilt = rebuiltNfRecordBytesV1(next, basis, "record");
      expect(TEXT.decode(rebuilt.bytes)).toBe(TEXT.decode(encodeNfRecordV1(structuredClone(next))));
      return rebuilt;
    };
    const first = rebuild(decoded, 0, "c");
    const second = rebuild(first.record, 1, "d");
    expect(second.fresh).toBeGreaterThan(0);
    expect(second.fresh * 10).toBeLessThan(first.fresh);
  });

  // The rebuild takes the basis's host-binding part of every module whose rows did not change
  // (`rebuiltNfRecordBytesV1`); a fresh module instance holds no part, so it rebuilds cold.
  it("rebuilds a chain of record deltas to the ids a fresh module computes cold", async () => {
    const binding = (slot: string, exportName: string, specifier = "solid-js") => ({
      slot,
      installedLibraryId: `lib:${specifier}`,
      specifier,
      exportName,
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    });
    const PATHS = ["src/App.tsx", "src/Grid.tsx", "src/List.tsx", "src/Row.tsx"];
    const recordAt = (ids: string, rows: NfRecordV1["hostBindings"]): NfRecordV1 => ({
      ...recordOf(PATHS.map((path, index) => ({ path, unitId: hex(ids[index]!) as NfUnitId }))),
      hostBindings: rows,
    });
    const app = [
      binding("src/App.tsx#createMemo", "createMemo"),
      binding("src/App.tsx#createSignal", "createSignal"),
    ];
    const row = binding("src/Row.tsx#createSignal", "createSignal");
    const storeRow = binding("src/Row.tsx#createSignal", "createSignal", "solid-js/store");
    const chain = [
      recordAt("abcd", [...app, binding("src/List.tsx#For", "For"), row]),
      // One module's rows change and another unit changes.
      recordAt("abce", [...app, binding("src/List.tsx#Index", "Index"), row]),
      // Only a unit changes: every part is the basis's.
      recordAt("fbce", [...app, binding("src/List.tsx#Index", "Index"), row]),
      // A row keeps its key and changes a field.
      recordAt("fbce", [...app, binding("src/List.tsx#Index", "Index"), storeRow]),
      // A module's rows are dropped and another module's added.
      recordAt("fbce", [...app, binding("src/Grid.tsx#For", "For"), storeRow]),
    ];
    const idOf = (record: NfRecordV1) => nfRecordIdOf(encodeNfRecordV1(record));
    const messages = chain.slice(1).map((target, index) =>
      encodeNfSuccessorV1(
        parts({
          basis: idOf(chain[index]!),
          record: { id: idOf(target), delta: nfRecordDeltaV1(chain[index]!, target) },
          units: [],
          correspondence: null,
        }),
      ),
    );
    vi.resetModules();
    const cold = await import("../src/index");
    const coldReason = (run: () => unknown): unknown => {
      try {
        run();
      } catch (error) {
        const { reason, field } = (error as NfUnitError).diagnostic;
        return { reason, field };
      }
      return "accepted";
    };
    // Warm: each step's basis is the record the step before rebuilt.
    let held: NfRecordV1 = chain[0]!;
    messages.forEach((message, index) => {
      const target = chain[index + 1]!;
      const basisId = idOf(chain[index]!);
      const warmBasis = (id: NfRecordId) => (id === basisId ? held : undefined);
      const coldBasis = structuredClone(chain[index]!);
      const coldHeld = (id: NfRecordId) => (id === basisId ? coldBasis : undefined);
      const warm = decodeNfSuccessorV1(message, { verify: "issuer" }, warmBasis);
      expect(warm.record.id).toBe(
        cold.decodeNfSuccessorV1(message, { verify: "issuer" }, coldHeld).record.id,
      );
      expect(warm.record.id).toBe(nfRecordIdOf(cold.encodeNfRecordV1(structuredClone(target))));
      expect(warm.record.value).toEqual(target);
      // A message naming another record's id is refused warm, as cold.
      const wrong = mutated(message, (value) => {
        value.record.id = idOf(chain[0]!);
      });
      reason(() => decodeNfSuccessorV1(wrong, { verify: "issuer" }, warmBasis), "id-mismatch");
      expect(
        coldReason(() => cold.decodeNfSuccessorV1(wrong, { verify: "issuer" }, coldHeld)),
      ).toEqual({ reason: "id-mismatch", field: "record.delta" });
      held = warm.record.value;
    });
  });

  it("refuses a malformed head, an off-roster unit and inconsistent correspondence", () => {
    const bytes = encodeNfSuccessorV1(parts());
    const edit = (change: (v: any) => void) => mutated(bytes, change);
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.extra = 1;
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "message.extra",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.binding.kind = "elsewhere";
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "binding.kind",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.correspondence.step = "maybe";
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "correspondence.step",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.correspondence.next = hex("6");
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "correspondence.next",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.units[0].id = hex("4");
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "units[0].id",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.projection = "server";
          }),
          { verify: "issuer" },
        ),
      "malformed",
      "record.bytes.projection",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.abi = "nf-successor/7";
          }),
          { verify: "issuer" },
        ),
      "unsupported-abi",
      "abi",
    );
    reason(
      () =>
        decodeNfSuccessorV1(
          edit((v) => {
            v.units[0].bytes.module.nfWireVersion = 12;
          }),
          { verify: "issuer" },
        ),
      "unsupported-abi",
      "module.nfWireVersion",
    );
    reason(
      () =>
        encodeNfSuccessorV1(
          parts({
            correspondence: { ...parts().correspondence!, next: hex("6") as NfRecordId },
          }),
        ),
      "malformed",
      "correspondence.next",
    );
    reason(() => encodeNfSuccessorV1(parts({ binding: { kind: "server" } as never })), "malformed");
  });

  // Moved from the deleted program client envelope codec: its binding fields are the
  // `program-client` binding's, and its transition is the record-keyed correspondence.
  describe("Program client binding", () => {
    const SOURCE = {
      querySourceId: hex("a"),
      importingModulePath: "karst-programs/demo/Main.tsx",
      declarationNodeId: hex("b"),
      callNodeId: hex("c"),
      localName: "load",
      targetModulePath: "src/data.ts",
      exportName: "load",
      sourceDeclarationNodeId: hex("d"),
    } as const;
    const PROGRAM = {
      kind: "program-client",
      programRevisionId: `mpr1_b3:${"c".repeat(32)}`,
      predecessorProgramRevisionId: `mpr1_b3:${"b".repeat(32)}`,
      clientReleaseImageId: IMAGE,
      acceptedSelector: {
        acceptedRevisionId: `apr2_b3:${"d".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"e".repeat(32)}`,
      },
      activationId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      querySources: [SOURCE],
    } as const;
    const programBytes = () => encodeNfSuccessorV1(parts({ binding: PROGRAM }));

    it("round-trips the binding with its query sources and no stream", () => {
      const decoded = decodeNfSuccessorV1(programBytes(), { verify: "stored" });
      expect(decoded.binding).toEqual(PROGRAM);
      expect(Object.keys(JSON.parse(TEXT.decode(programBytes())).binding)).toEqual([
        "acceptedSelector",
        "activationId",
        "clientReleaseImageId",
        "kind",
        "predecessorProgramRevisionId",
        "programRevisionId",
        "querySources",
      ]);
    });

    it("refuses any key set other than the closed one and identities it does not admit", () => {
      const edit = (change: (v: any) => void) => mutated(programBytes(), change);
      const decode = (value: object) => () => decodeNfSuccessorV1(value, { verify: "issuer" });
      reason(
        decode(
          edit((v) => {
            delete v.binding.activationId;
          }),
        ),
        "malformed",
        "binding.activationId",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.envelope = "AQID";
          }),
        ),
        "malformed",
        "binding.envelope",
      );
      reason(
        decode(
          edit((v) => {
            delete v.binding.querySources;
          }),
        ),
        "malformed",
        "binding.querySources",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.activationId = "not-a-uuid";
          }),
        ),
        "malformed",
        "binding.activationId",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.clientReleaseImageId = "b3:short";
          }),
        ),
        "malformed",
        "binding.clientReleaseImageId",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.programRevisionId = "mpr1_b3:x";
          }),
        ),
        "malformed",
        "binding.programRevisionId",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.predecessorProgramRevisionId = 7;
          }),
        ),
        "malformed",
        "binding.predecessorProgramRevisionId",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.acceptedSelector.zextra = "x";
          }),
        ),
        "malformed",
        "binding.acceptedSelector.zextra",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.querySources = [v.binding.querySources[0], v.binding.querySources[0]];
          }),
        ),
        "malformed",
        "binding.querySources",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.querySources[0].zextra = "x";
          }),
        ),
        "malformed",
        "binding.querySources",
      );
      reason(
        decode(
          edit((v) => {
            v.binding.stream = { streamId: "s1" };
          }),
        ),
        "malformed",
        "binding.stream.seq",
      );
    });

    it("owns catalog correspondence as a complete frozen pair and refuses a partial one", () => {
      const MAIN = "karst-programs/demo/Main.tsx";
      const correspondence = {
        ...parts().correspondence!,
        catalogPairs: [
          {
            previous: { modulePath: MAIN, occurrence: [1, 2], kind: "createSignal" as const },
            next: { modulePath: MAIN, occurrence: [1, 3], kind: "createSignal" as const },
          },
        ],
        catalogResets: {
          previous: [{ modulePath: MAIN, occurrence: [4], kind: "component" as const }],
          next: [],
        },
      };
      const bytes = encodeNfSuccessorV1(parts({ binding: PROGRAM, correspondence }));
      const decoded = decodeNfSuccessorV1(bytes, { verify: "stored" }).correspondence!;
      expect(decoded).toEqual(correspondence);
      expect(Object.isFrozen(decoded.catalogPairs)).toBe(true);
      expect(Object.isFrozen(decoded.catalogPairs?.[0]?.previous.occurrence)).toBe(true);
      expect(Object.isFrozen(decoded.catalogResets?.previous[0])).toBe(true);
      const decode = (value: object) => () => decodeNfSuccessorV1(value, { verify: "issuer" });
      reason(
        decode(
          mutated(bytes, (v) => {
            delete v.correspondence.catalogResets;
          }),
        ),
        "malformed",
        "correspondence.catalogPairs",
      );
      reason(
        decode(
          mutated(bytes, (v) => {
            v.correspondence.catalogPairs[0].previous.occurrence = [-1];
          }),
        ),
        "malformed",
        "correspondence.catalogPairs",
      );
    });

    it("owns the site pairs an NF operation batch kept and refuses a malformed ref", () => {
      const ref = (siteId: string) => ({
        container: { kind: "module" as const, modulePath: "karst-programs/demo/Main.tsx" },
        siteId,
      });
      const correspondence = {
        ...parts().correspondence!,
        sitePairs: [{ previous: ref("s3"), next: ref("s4") }],
      };
      const bytes = encodeNfSuccessorV1(parts({ binding: PROGRAM, correspondence }));
      const decoded = decodeNfSuccessorV1(bytes, { verify: "stored" }).correspondence!;
      expect(decoded).toEqual(correspondence);
      expect(Object.isFrozen(decoded.sitePairs?.[0])).toBe(true);
      const decode = (value: object) => () => decodeNfSuccessorV1(value, { verify: "issuer" });
      reason(
        decode(
          mutated(bytes, (v) => {
            v.correspondence.sitePairs[0].next.siteId = "x";
          }),
        ),
        "malformed",
        "correspondence.sitePairs[0]",
      );
      reason(
        decode(
          mutated(bytes, (v) => {
            v.correspondence.sitePairs[0].zextra = 1;
          }),
        ),
        "malformed",
        "correspondence.sitePairs[0].zextra",
      );
      reason(
        decode(
          mutated(bytes, (v) => {
            v.correspondence.sitePairs = Array.from({ length: 65_537 }, () =>
              structuredClone(v.correspondence.sitePairs[0]),
            );
          }),
        ),
        "malformed",
        "correspondence.sitePairs",
      );
    });

    it("owns the rows an NF operation batch removed and made and refuses a malformed ref", () => {
      const ref = (siteId: string) => ({
        container: { kind: "module" as const, modulePath: "karst-programs/demo/Main.tsx" },
        siteId,
      });
      const correspondence = {
        ...parts().correspondence!,
        batchRows: { removed: [ref("s3")], made: [ref("s4"), ref("s5")] },
      };
      const bytes = encodeNfSuccessorV1(parts({ binding: PROGRAM, correspondence }));
      const decoded = decodeNfSuccessorV1(bytes, { verify: "stored" }).correspondence!;
      expect(decoded).toEqual(correspondence);
      expect(Object.isFrozen(decoded.batchRows?.made)).toBe(true);
      const decode = (value: object) => () => decodeNfSuccessorV1(value, { verify: "issuer" });
      reason(
        decode(
          mutated(bytes, (v) => {
            v.correspondence.batchRows.removed[0].siteId = "x";
          }),
        ),
        "malformed",
        "correspondence.batchRows.removed[0]",
      );
      reason(
        decode(
          mutated(bytes, (v) => {
            delete v.correspondence.batchRows.made;
          }),
        ),
        "malformed",
        "correspondence.batchRows.made",
      );
      reason(
        decode(
          mutated(bytes, (v) => {
            v.correspondence.batchRows.made = Array.from({ length: 65_537 }, () =>
              structuredClone(v.correspondence.batchRows.made[0]),
            );
          }),
        ),
        "malformed",
        "correspondence.batchRows.made",
      );
    });
  });

  it("refuses noncanonical stored text and accepts it from the issuer", () => {
    const pretty = JSON.stringify(JSON.parse(TEXT.decode(encodeNfSuccessorV1(parts()))), null, 2);
    reason(() => decodeNfSuccessorV1(pretty, { verify: "stored" }), "noncanonical", "message");
    expect(decodeNfSuccessorV1(pretty, { verify: "issuer" }).record.id).toBe(RECORD_ID);
  });
});
