import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, it, vi } from "vitest";
import {
  authoredSiteRoster,
  encodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryDigestV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  type AuthoredSiteRosterRow,
} from "../src/index";
import {
  admitUiArtifactPieceV1,
  decodeUiPlanPartsV1,
  uiPlanPartIdsV1,
  decodeUiArtifactV1,
  encodeUiArtifactV1,
  uiArtifactPiecesV1,
  bindUiArtifactPiecesV1,
  uiArtifactImageEntriesFromBytesV1,
  UI_ARTIFACT_ENTRY_KEY,
  uiArtifactPieceEntryKeyV1,
  type UiArtifactV1,
} from "../src/ui-artifact";
import { uiPlanPartsV1 } from "../src/ui-plan-parts";
import { admitUiPlanV1, uiPlanImageDigestV1, UI_PLAN_ENTRY_KEY } from "../src/ui-plan";

const encoder = new TextEncoder();
const hash = (value: string) => hashCanonicalId("b3:", encoder.encode(value));
const SERVER = "uiModules/server.js";
const SERVER_SOURCE = "export default function Page() { return null; }\n";
const nativeDataBytes = encodeNativeSolidDataOperations({
  revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [],
  queries: [],
  actions: [],
  reads: [],
  activeView: [],
  exports: [],
  router: {
    rootRouteId: "root",
    routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }],
  },
  routes: [{ routeId: "root", pathContract: "/" }],
});
const rows: AuthoredSiteRosterRow[] = [
  {
    kind: "declaration",
    nfKind: "ComponentDecl",
    ref: { container: { kind: "module", modulePath: "app.tsx" }, siteId: "s0" },
    sourceParent: null,
    occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
    contentId: hash("Page"),
    span: { start: 0, end: 90 },
    declarations: [{ scope: "module", modulePath: "app.tsx", localName: "Page" }],
  },
];
const sourceRoster = authoredSiteRoster({
  revision: 1,
  head: {
    sessionId: "s",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${hash("project").slice(3)}`,
  },
  rows,
});

/** A complete carrier; `siteId` outside the roster makes one that fails source membership. */
function carrier(siteId = "s0", compilerInput = "inputs"): UiArtifactV1 {
  const server = { entryKey: SERVER, exportName: "default", declarationSlot: "app.tsx#Page" };
  return {
    plan: admitUiPlanV1({
      revision: 1,
      sourceRosterId: sourceRoster.rosterId,
      compilerInputId: hash(compilerInput),
      nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeDataBytes),
      entry: { server, client: null },
      modules: [{ entryKey: SERVER, digest: hash(SERVER_SOURCE), side: "server" }],
      sites: [
        {
          site: { ...rows[0]!.ref, siteId },
          placement: "server",
          initial: "ssr",
          server,
          client: null,
          errorOwner: null,
          recovery: "authored-error",
          queryUseSiteIds: [],
          reasons: [],
        },
      ],
      slots: [],
      regions: [],
      routeIds: ["root"],
      queryUseSiteIds: [],
      renderAuthority: "permissive-node-managed-reads",
      retention: "ineligible",
    }),
    sourceRoster,
    serverModules: { [SERVER]: SERVER_SOURCE },
  };
}

async function freshProcess(): Promise<typeof import("../src/ui-artifact")> {
  vi.resetModules();
  return import("../src/ui-artifact");
}

describe("UI artifact pieces", () => {
  it("reuses only issued pieces and rechecks arbitrary input after mutation", () => {
    const bytes = encodeUiArtifactV1(carrier());
    const parts = uiArtifactPiecesV1(bytes).map((part) => ({ id: part.id, bytes: part.bytes }));
    const supplied = parts[0]!;
    const original = supplied.bytes.slice();
    const issued = admitUiArtifactPieceV1(supplied);
    expect(admitUiArtifactPieceV1(issued)).toBe(issued);
    issued.bytes.fill(0);
    expect(issued.bytes).toEqual(original);
    bindUiArtifactPiecesV1(bytes.slice(), parts);
    supplied.bytes.fill(0);
    expect(() => admitUiArtifactPieceV1(supplied)).toThrow(/artifact.piece/);
    expect(() => bindUiArtifactPiecesV1(bytes.slice(), parts)).toThrow(/artifact.piece/);
    expect(issued.bytes).toEqual(original);
  });
  it("admits standalone plan parts with the same exact identities as the carrier", () => {
    const value = carrier();
    const parts = uiPlanPartsV1(value.plan);
    const supplied = parts.rows.map((part) => ({ id: part.id, bytes: part.bytes }));
    const byId = new Map(supplied.map((part) => [part.id, part]));
    const plan = decodeUiPlanPartsV1(parts.index, (id) => byId.get(id));
    expect(plan).toEqual(value.plan);
    expect(uiPlanImageDigestV1(plan)).toBe(parts.index.id);
    expect(uiPlanPartIdsV1(parts.index)).toEqual(parts.rows.map((part) => part.id));
    const retained = uiPlanPartsV1(plan);
    expect(admitUiArtifactPieceV1(retained.index)).toBe(retained.index);
    for (const row of retained.rows) expect(admitUiArtifactPieceV1(row)).toBe(row);
    supplied[0]!.bytes.fill(0);
    expect(retained.rows[0]!.bytes).toEqual(parts.rows[0]!.bytes);
    expect(() => decodeUiPlanPartsV1(parts.index, () => undefined)).toThrow(/artifact.piece/);
    expect(() => decodeUiPlanPartsV1(parts.index, () => parts.index)).toThrow(/artifact.piece/);
    expect(() => decodeUiPlanPartsV1(parts.index, (id) => byId.get(id))).toThrow(/artifact.piece/);
  });

  it("reuses the admitted rows of an owned plan part in a metadata-only successor", () => {
    const before = uiPlanPartsV1(carrier().plan);
    const after = uiPlanPartsV1(carrier("s0", "other inputs").plan);
    expect(after.rows.map((part) => part.id)).toEqual(before.rows.map((part) => part.id));
    const owned = new Map(
      before.rows.map((part) => [
        part.id,
        admitUiArtifactPieceV1({ id: part.id, bytes: part.bytes }),
      ]),
    );
    const index = (parts: typeof before) =>
      admitUiArtifactPieceV1({ id: parts.index.id, bytes: parts.index.bytes });
    const first = decodeUiPlanPartsV1(index(before), (id) => owned.get(id));
    const next = decodeUiPlanPartsV1(index(after), (id) => owned.get(id));
    expect(next.compilerInputId).toBe(hash("other inputs"));
    expect(next.sites[0]).toBe(first.sites[0]);
    expect(uiPlanPartsV1(next).rows.map((part) => part.id)).toEqual(
      before.rows.map((part) => part.id),
    );
  });
  it("decodes one owned plan part again under a different browser entry key", () => {
    const keyed = (browserEntryKey: string) => {
      const server = { entryKey: SERVER, exportName: "default", declarationSlot: "app.tsx#Page" };
      return admitUiPlanV1({
        revision: 1,
        sourceRosterId: sourceRoster.rosterId,
        compilerInputId: hash("inputs"),
        nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeDataBytes),
        entry: { server, client: null },
        browserEntryKey,
        modules: [
          { entryKey: SERVER, digest: hash(SERVER_SOURCE), side: "server" },
          { entryKey: browserEntryKey, digest: hash(browserEntryKey), side: "client" },
        ],
        sites: [
          {
            site: rows[0]!.ref,
            placement: "client",
            initial: "ssr",
            server,
            client: {
              entryKey: browserEntryKey,
              exportName: "default",
              declarationSlot: "app.tsx#Page",
            },
            errorOwner: null,
            recovery: "native-client",
            queryUseSiteIds: [],
            reasons: [],
          },
        ],
        slots: [],
        regions: [],
        routeIds: ["root"],
        queryUseSiteIds: [],
        renderAuthority: "permissive-node-managed-reads",
        retention: "ineligible",
      });
    };
    const [one, two] = [
      uiPlanPartsV1(keyed("assets/one.js")),
      uiPlanPartsV1(keyed("assets/two.js")),
    ];
    expect(two.rows.map((part) => part.id)).toEqual(one.rows.map((part) => part.id));
    const owned = new Map(
      one.rows.map((part) => [part.id, admitUiArtifactPieceV1({ id: part.id, bytes: part.bytes })]),
    );
    const decode = (parts: typeof one) =>
      decodeUiPlanPartsV1(
        admitUiArtifactPieceV1({ id: parts.index.id, bytes: parts.index.bytes }),
        (id) => owned.get(id),
      );
    expect(decode(one).sites[0]!.client?.entryKey).toBe("assets/one.js");
    expect(decode(two).sites[0]!.client?.entryKey).toBe("assets/two.js");
    expect(decode(one).sites[0]!.client?.entryKey).toBe("assets/one.js");
  });
  it("stores only ids in the carrier and recovers from explicitly loaded pieces", async () => {
    const value = carrier();
    const bytes = encodeUiArtifactV1(value);
    const pieces = uiArtifactPiecesV1(bytes);
    const descriptor = new TextDecoder().decode(bytes);
    expect(descriptor).not.toContain(SERVER_SOURCE);
    expect(descriptor).not.toContain("placement");
    expect(descriptor).toContain(value.sourceRoster.rosterId);
    const receiver = await freshProcess();
    expect(() => receiver.decodeUiArtifactV1(bytes)).toThrow(/artifact.pieces/);
    receiver.bindUiArtifactPiecesV1(bytes, pieces);
    const first = receiver.decodeUiArtifactV1(bytes);
    expect(first).toEqual(value);
    expect(receiver.decodeUiArtifactV1(bytes.slice())).toBe(first);
    const entries = receiver.uiArtifactImageEntriesFromBytesV1(bytes);
    expect(entries.find((entry) => entry.key === UI_ARTIFACT_ENTRY_KEY)?.bytes).toEqual(bytes);
    expect(entries.find((entry) => entry.key === UI_PLAN_ENTRY_KEY)?.digest).toBe(
      uiPlanImageDigestV1(value.plan),
    );
    expect(
      new TextDecoder().decode(entries.find((entry) => entry.key === UI_PLAN_ENTRY_KEY)!.bytes),
    ).not.toContain("placement");
    for (const piece of pieces)
      expect(entries.find((entry) => entry.key === uiArtifactPieceEntryKeyV1(piece.id))).toEqual({
        key: uiArtifactPieceEntryKeyV1(piece.id),
        bytes: piece.bytes,
        digest: piece.id,
      });
    expect(entries.find((entry) => entry.key === SERVER)?.bytes).toEqual(
      encoder.encode(SERVER_SOURCE),
    );
  });

  it("issues detached entry bytes equal to each piece on every read", () => {
    const bytes = encodeUiArtifactV1(carrier());
    const pieces = uiArtifactPiecesV1(bytes);
    const first = uiArtifactImageEntriesFromBytesV1(bytes);
    const expected = first.map((entry) => ({ ...entry, bytes: entry.bytes.slice() }));
    for (const entry of first) entry.bytes.fill(0);
    const second = uiArtifactImageEntriesFromBytesV1(bytes);
    expect(second).toEqual(expected);
    for (const [index, entry] of second.entries())
      expect(entry.bytes).not.toBe(first[index]!.bytes);
    expect(second.find((entry) => entry.key === UI_ARTIFACT_ENTRY_KEY)?.bytes).toEqual(bytes);
    for (const piece of pieces) {
      const entry = second.find((value) => value.key === uiArtifactPieceEntryKeyV1(piece.id))!;
      expect(entry.bytes).toEqual(piece.bytes);
      expect(hashCanonicalId("b3:", entry.bytes)).toBe(piece.id);
    }
  });

  it("refuses missing and corrupted pieces before serving", async () => {
    const bytes = encodeUiArtifactV1(carrier());
    const pieces = uiArtifactPiecesV1(bytes);
    const receiver = await freshProcess();
    expect(() => receiver.bindUiArtifactPiecesV1(bytes.slice(), pieces.slice(1))).toThrow(
      /artifact.piece/,
    );
    const corrupt = pieces.map((part, index) =>
      index === 0 ? { id: part.id, bytes: Uint8Array.of(0) } : part,
    );
    expect(() => receiver.bindUiArtifactPiecesV1(bytes.slice(), corrupt)).toThrow(/artifact.piece/);
  });

  it("reuses module and plan-owner parts across metadata-only successors", () => {
    const before = encodeUiArtifactV1(carrier("s0", "before"));
    const successor = carrier("s0", "after");
    let encoded = 0;
    let wholePlans = 0;
    const observed = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = observed.__karstWorkSinkV1;
    observed.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "program.ui-artifact.piece-encoded") encoded += amount;
      },
      span: (name: string) => {
        if (name === "program.encode-ui-plan") wholePlans += 1;
      },
      mark: () => undefined,
    };
    let after: Uint8Array;
    try {
      after = encodeUiArtifactV1(successor);
      const entries = uiArtifactImageEntriesFromBytesV1(after);
      expect(entries.find((entry) => entry.key === UI_PLAN_ENTRY_KEY)?.digest).toBe(
        uiPlanImageDigestV1(successor.plan),
      );
    } finally {
      if (previous === undefined) delete observed.__karstWorkSinkV1;
      else observed.__karstWorkSinkV1 = previous;
    }
    // Only the two small indexes are encoded; no module, plan-owner or roster body is hashed.
    expect(encoded).toBe(2);
    expect(wholePlans).toBe(0);
    const oldParts = uiArtifactPiecesV1(before);
    const nextParts = uiArtifactPiecesV1(after);
    expect(oldParts.filter((part) => !nextParts.some((next) => part.id === next.id))).toHaveLength(
      1,
    );
    expect(nextParts.find((part) => part.id === hash(SERVER_SOURCE))).toBe(
      oldParts.find((part) => part.id === hash(SERVER_SOURCE)),
    );
  });

  it("keeps route bodies in owner parts and restores canonical order and changed metadata", async () => {
    const base = carrier();
    const other = {
      ...rows[0]!,
      ref: { container: { kind: "module" as const, modulePath: "z.tsx" }, siteId: "s0" },
      declarations: [{ scope: "module" as const, modulePath: "z.tsx", localName: "Page" }],
    };
    const roster = authoredSiteRoster({
      revision: 1,
      head: sourceRoster.head,
      rows: [...rows, other],
    });
    const value: UiArtifactV1 = {
      ...base,
      sourceRoster: roster,
      plan: admitUiPlanV1({
        ...base.plan,
        sourceRosterId: roster.rosterId,
        sites: [
          ...base.plan.sites,
          {
            ...base.plan.sites[0],
            site: other.ref,
            server: { ...base.plan.entry.server, declarationSlot: "z.tsx#Page" },
          },
        ],
        routeIds: ["a", "z"],
        routes: [
          {
            routeId: "a",
            component: other.ref,
            render: "server",
            params: [],
            search: false,
            slots: [],
            regions: [],
          },
          {
            routeId: "z",
            component: rows[0]!.ref,
            render: "server",
            params: [],
            search: false,
            slots: [],
            regions: [],
          },
        ],
      }),
    };
    const before = encodeUiArtifactV1(value);
    const parts = uiArtifactPiecesV1(before);
    const planIndex = parts.find((part) =>
      new TextDecoder().decode(part.bytes).startsWith('["ui-plan-index-v1"'),
    )!;
    expect(new TextDecoder().decode(planIndex.bytes)).not.toContain('"render"');
    const byOwner = (bytes: Uint8Array) =>
      uiArtifactPiecesV1(bytes).filter((part) =>
        new TextDecoder().decode(part.bytes).startsWith('["ui-plan-module-v1"'),
      );
    const metadataOnly = encodeUiArtifactV1({
      ...value,
      plan: { ...value.plan, compilerInputId: hash("route-next") },
    });
    expect(byOwner(metadataOnly)).toEqual(byOwner(before));
    const changed = encodeUiArtifactV1({
      ...value,
      plan: {
        ...value.plan,
        routes: value.plan.routes!.map((row) =>
          row.routeId === "a" ? { ...row, search: true } : row,
        ),
      },
    });
    expect(
      byOwner(changed).filter((part) => !byOwner(before).some((prior) => prior.id === part.id)),
    ).toHaveLength(1);
    const receiver = await freshProcess();
    receiver.bindUiArtifactPiecesV1(before, parts);
    expect(receiver.decodeUiArtifactV1(before).plan).toEqual(value.plan);
    receiver.bindUiArtifactPiecesV1(changed, uiArtifactPiecesV1(changed));
    expect(
      receiver.decodeUiArtifactV1(changed).plan.routes?.map((row) => [row.routeId, row.search]),
    ).toEqual([
      ["a", true],
      ["z", false],
    ]);
    const changedOwner = byOwner(changed).find(
      (part) => !byOwner(before).some((prior) => prior.id === part.id),
    )!;
    expect(() =>
      receiver.bindUiArtifactPiecesV1(
        changed,
        uiArtifactPiecesV1(changed).filter((part) => part.id !== changedOwner.id),
      ),
    ).toThrow(/artifact.piece/);
  });

  it("admits extra modules only by matching content name and an entry import", () => {
    const value = carrier();
    const ownerSource = "export default client => [() => {}, () => {}];\n";
    const ownerId = hash(ownerSource);
    const ownerKey = `uiModules/${ownerId.slice(3)}.js`;
    const entrySource = `import owner from "./${ownerId.slice(3)}.js";\n${SERVER_SOURCE}`;
    const withOwner = {
      ...value,
      plan: {
        ...value.plan,
        modules: [{ entryKey: SERVER, digest: hash(entrySource), side: "server" as const }],
      },
      serverModules: { [SERVER]: entrySource, [ownerKey]: ownerSource },
    };
    expect(() => encodeUiArtifactV1(withOwner)).not.toThrow();
    expect(() =>
      encodeUiArtifactV1({
        ...withOwner,
        serverModules: { ...withOwner.serverModules, [ownerKey]: "different" },
      }),
    ).toThrow();
    expect(() =>
      encodeUiArtifactV1({
        ...value,
        serverModules: { ...value.serverModules, [ownerKey]: ownerSource },
      }),
    ).toThrow();
  });

  it("preserves BOM and non-BMP module text across cold reads and refuses lone surrogates", async () => {
    const value = carrier();
    const source = "\uFEFFexport default function Page() { return '𐀀'; }\n";
    const withSource = (source: string) => ({
      ...value,
      plan: {
        ...value.plan,
        modules: [{ entryKey: SERVER, digest: hash(source), side: "server" as const }],
      },
      serverModules: { [SERVER]: source },
    });
    const bytes = encodeUiArtifactV1(withSource(source));
    const receiver = await freshProcess();
    receiver.bindUiArtifactPiecesV1(bytes.slice(), uiArtifactPiecesV1(bytes));
    expect(receiver.decodeUiArtifactV1(bytes.slice()).serverModules[SERVER]).toBe(source);
    expect(() => encodeUiArtifactV1(withSource("export default () => '\uD800';"))).toThrow(
      /module-text/,
    );
    expect(() => encodeUiArtifactV1(withSource("export default () => '\uDC00';"))).toThrow(
      /module-text/,
    );
  });

  it("refuses noncanonical owner grouping and plan-index bytes on cold decode", async () => {
    const bytes = encodeUiArtifactV1(carrier());
    const original = uiArtifactPiecesV1(bytes);
    const descriptor = JSON.parse(new TextDecoder().decode(bytes));
    const planPiece = original.find((piece) => piece.id === descriptor[1])!;
    const plan = JSON.parse(new TextDecoder().decode(planPiece.bytes));
    const owner = original.find((piece) => piece.id === plan[2][0])!;
    const wrongOwner = JSON.parse(new TextDecoder().decode(owner.bytes));
    wrongOwner[1] = "wrong.tsx";
    const changedOwner = {
      id: hash(JSON.stringify(wrongOwner)),
      bytes: encoder.encode(JSON.stringify(wrongOwner)),
    };
    const changedPlan = [...plan];
    changedPlan[2] = [changedOwner.id];
    const changedPlanText = JSON.stringify(changedPlan);
    const replacement = { id: hash(changedPlanText), bytes: encoder.encode(changedPlanText) };
    expect(() => decodeUiPlanPartsV1(replacement, () => changedOwner)).toThrow(/noncanonical-plan/);
    const changedDescriptor = [...descriptor];
    changedDescriptor[1] = replacement.id;
    const receiver = await freshProcess();
    expect(() =>
      receiver.bindUiArtifactPiecesV1(
        encoder.encode(JSON.stringify(changedDescriptor)),
        original
          .filter((piece) => piece.id !== planPiece.id && piece.id !== owner.id)
          .concat([changedOwner, replacement]),
      ),
    ).toThrow(/noncanonical-plan/);
    const spacedText = ` ${new TextDecoder().decode(planPiece.bytes)}`;
    const spaced = { id: hash(spacedText), bytes: encoder.encode(spacedText) };
    changedDescriptor[1] = spaced.id;
    expect(() => decodeUiPlanPartsV1(spaced, () => owner)).toThrow(/noncanonical-plan/);
    expect(() =>
      receiver.bindUiArtifactPiecesV1(
        encoder.encode(JSON.stringify(changedDescriptor)),
        original.filter((piece) => piece.id !== planPiece.id).concat([spaced]),
      ),
    ).toThrow(/noncanonical-plan/);
  });

  it("rejects altered carriers, duplicate modules and non-byte inputs with the UI code", async () => {
    const bytes = encodeUiArtifactV1(carrier());
    const pieces = uiArtifactPiecesV1(bytes);
    const receiver = await freshProcess();
    expect(() => receiver.bindUiArtifactPiecesV1(bytes.slice(), [...pieces, pieces[0]!])).toThrow(
      /artifact.pieces/,
    );
    expect(() =>
      receiver.bindUiArtifactPiecesV1(bytes.slice(), [
        ...pieces,
        { id: hash("unreferenced piece"), bytes: encoder.encode("unreferenced piece") },
      ]),
    ).toThrow(/artifact.unreferenced-piece/);
    const value = JSON.parse(new TextDecoder().decode(bytes));
    value[5].push(value[5][0]);
    expect(() =>
      receiver.bindUiArtifactPiecesV1(encoder.encode(JSON.stringify(value)), pieces),
    ).toThrow(/noncanonical/);
    expect(() => receiver.decodeUiArtifactV1([] as unknown as Uint8Array)).toThrow(
      /artifact.bytes/,
    );
    bindUiArtifactPiecesV1(bytes, pieces);
    bytes[bytes.length - 1]! ^= 1;
    expect(() => decodeUiArtifactV1(bytes)).toThrow(/artifact/);
  });
});
