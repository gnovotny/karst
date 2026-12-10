import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION,
  AcceptedServerArtifactAdmissionError,
  AcceptedServerArtifactPieceMissingError,
  acceptedServerArtifactFieldsOf,
  acceptedServerArtifactPieceIdsOfArtifact,
  acceptedServerArtifactPieceOf,
  acceptedServerArtifactPieceSource,
  acceptedServerArtifactPiecesOf,
  canonicalAcceptedServerArtifactPieceJson,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  encodeAcceptedServerArtifactWithId,
} from "../src/accepted-artifact-codec.js";
import { artifactChunksOf, decodeArtifactJsonValue } from "../src/accepted-artifact-pieces.js";
import { previewAdmissionOf, type VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { isDeepFrozenData, knownDeepFrozenData } from "../src/frozen-artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { nfArtifact, linkedServerOperationArtifact } from "./fixtures/nf.js";
import { uiPieceArtifact } from "./fixtures/ui-artifact.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import {
  decodeUiArtifactV1,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsServingBytesV1,
  decodeNativeSolidDataOperations,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
} from "@karst/atlas";

/** The piece source of bytes this process encoded. */
const piecesOf = (bytes: Uint8Array) =>
  acceptedServerArtifactPieceSource(acceptedServerArtifactPiecesOf(bytes));

/** The element JSON (piece references or inline rows) of a chunked list in bytes this process encoded. */
function chunkedElements(encoded: Uint8Array, list: unknown): unknown[] {
  const pieces = acceptedServerArtifactPiecesOf(encoded);
  return (list as { $chunks: string[] }).$chunks.flatMap(
    (id) =>
      JSON.parse(
        new TextDecoder().decode(pieces.find((piece) => piece.id === id)!.bytes),
      ) as unknown[],
  );
}

/** A chunked list of `elements`, cut as the encoder cuts it: its reference and chunk pieces. */
function chunkedList(elements: readonly unknown[]): {
  readonly list: unknown;
  readonly pieces: readonly { id: `b3:${string}`; bytes: Uint8Array }[];
} {
  const chunks = artifactChunksOf(
    elements.map((element) => canonicalAcceptedServerArtifactPieceJson(element as object)),
  );
  return { list: JSON.parse(chunks.text) as unknown, pieces: chunks.pieces };
}

/** Counts of the work counters `run` reports. */
function counted<T>(run: () => T): { readonly value: T; readonly counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: run(), counts };
  } finally {
    delete global.__karstWorkSinkV1;
  }
}

function artifact(overrides: Partial<VersionArtifact> = {}): VersionArtifact {
  return {
    v: "served-version-1",
    tenantId: "tenant-1",
    emitterAbi: "test-emitter-v1",
    routes: [],
    residue: [],
    nfProto: new Uint8Array([1, 2, 3]),
    ...overrides,
  };
}

describe("accepted server artifact codec", () => {
  it("keeps a whole-project list as chunks, so a changed element stores only its chunk", () => {
    const rows = (changed: number) =>
      Array.from({ length: 400 }, (_, index) => ({
        modulePath: `src/m${index}.ts`,
        name: index === changed ? `Changed${index}` : `Export${index}`,
      }));
    const textsOf = (list: readonly object[]) =>
      list.map((row) => canonicalAcceptedServerArtifactPieceJson(row));
    const first = artifactChunksOf(textsOf(rows(-1)));
    const second = counted(() => artifactChunksOf(textsOf(rows(200))));
    expect(first.pieces.length).toBeGreaterThan(8);
    const added = second.value.pieces.filter(
      (piece) => !first.pieces.some((prior) => prior.id === piece.id),
    );
    // The changed row's key is its text, so its cut may move: its chunk, and at most the next.
    expect(added.length).toBeGreaterThanOrEqual(1);
    expect(added.length).toBeLessThanOrEqual(2);
    expect(second.counts.get("server-host.artifact-chunk.encoded")).toBe(added.length);
    // Warm = cold: a decode reads the elements back in order, and the chunks of the decoded list
    // are the encoded ones.
    const source = acceptedServerArtifactPieceSource(
      second.value.pieces.map((piece) => ({ id: piece.id, bytes: Uint8Array.from(piece.bytes) })),
    );
    const decoded = decodeArtifactJsonValue(JSON.parse(second.value.text), source);
    expect(decoded).toEqual(rows(200));
    expect(artifactChunksOf(textsOf(decoded as object[])).text).toBe(second.value.text);
    for (const piece of second.value.pieces)
      expect(piece.id).toBe(hashCanonicalId("b3:", piece.bytes));
    // A missing or substituted chunk refuses.
    const missing = second.value.pieces[0]!.id;
    expect(() =>
      decodeArtifactJsonValue(JSON.parse(second.value.text), (id) =>
        id === missing ? undefined : source(id),
      ),
    ).toThrow(AcceptedServerArtifactPieceMissingError);
    expect(() =>
      decodeArtifactJsonValue(JSON.parse(second.value.text), (id) =>
        id === missing ? new TextEncoder().encode("[1]") : source(id),
      ),
    ).toThrow(/differs from its bytes/u);
  });

  it("preserves the issued UI carrier through artifact encoding without rebinding its bodies", () => {
    const value = uiPieceArtifact("ui-issued");
    const ui = decodeUiArtifactV1(value.uiArtifact!);
    const encoded = counted(() => encodeAcceptedServerArtifact(value));
    expect(encoded.counts.get("program.ui-artifact.piece-encoded") ?? 0).toBe(0);
    expect(decodeUiArtifactV1(decodeAcceptedServerArtifact(encoded.value).uiArtifact!)).toBe(ui);
  });
  it("binds the complete native module closure and retains it across artifact-only changes", () => {
    const native = admitNativeSolidDataOperationsArtifact(
      {
        revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
        serverReferences: [],
        queries: [],
        actions: [],
        reads: [],
        activeView: [],
        exports: [],
        router: {
          rootRouteId: "root",
          routes: [
            { routeId: "root", pathContract: "/", children: ["leaf"], preloadQueryUseSiteIds: [] },
            { routeId: "leaf", pathContract: "/leaf", children: [], preloadQueryUseSiteIds: [] },
          ],
        },
        routes: [
          { routeId: "root", pathContract: "/" },
          { routeId: "leaf", parentRouteId: "root", pathContract: "/leaf" },
        ],
      },
      (_family, row) =>
        (row as { routeId: string }).routeId === "root" ? "src/root.ts" : "src/leaf.ts",
    );
    const index = nativeSolidDataOperationsEntryBytesOf(native);
    const parts = nativeSolidDataOperationsPiecesV1(index);
    expect(parts).toHaveLength(2);
    expect(() =>
      encodeAcceptedServerArtifact(
        artifact({
          nativeSolidDataOperations: nativeSolidDataOperationsServingBytesV1(index),
        }),
      ),
    ).toThrow();
    const value = artifact({ nativeSolidDataOperations: index });
    const first = encodeAcceptedServerArtifact(value);
    const retained = acceptedServerArtifactPiecesOf(first);
    const second = counted(() => encodeAcceptedServerArtifact({ ...value, v: "native-next" }));
    expect(second.counts.get("program.native-data-module-part.hashed.bytes") ?? 0).toBe(0);
    expect(second.counts.get("program.native-data-module-part.external-hashed.bytes") ?? 0).toBe(0);
    expect(second.counts.get("server-host.native-piece-copy.bytes") ?? 0).toBe(0);
    for (const part of parts)
      expect(
        acceptedServerArtifactPiecesOf(second.value).find((piece) => piece.id === part.id),
      ).toBe(retained.find((piece) => piece.id === part.id));
    const copied = retained.map((piece) => ({ id: piece.id, bytes: piece.bytes.slice() }));
    const cold = decodeAcceptedServerArtifact(
      first.slice(),
      acceptedServerArtifactPieceSource(copied),
    );
    expect(decodeNativeSolidDataOperations(cold.nativeSolidDataOperations!)).toEqual(
      native.operations,
    );
    expect(encodeAcceptedServerArtifact(cold)).toEqual(first);
    expect(() =>
      decodeAcceptedServerArtifact(first.slice(), (id) =>
        id === parts[0]!.id ? undefined : piecesOf(first)(id),
      ),
    ).toThrow(AcceptedServerArtifactPieceMissingError);
    expect(() =>
      decodeAcceptedServerArtifact(first.slice(), (id) =>
        id === parts[0]!.id ? parts[1]!.bytes : piecesOf(first)(id),
      ),
    ).toThrow();
    // The native index names its parts; the envelope lists none.
    const envelope = JSON.parse(new TextDecoder().decode(first));
    envelope.nativePieces = parts.map((part) => part.id);
    expect(() =>
      decodeAcceptedServerArtifact(
        new TextEncoder().encode(canonicalAcceptedServerArtifactPieceJson(envelope)),
        piecesOf(first),
      ),
    ).toThrow();
  });

  it("retains unchanged owner rows and emitted module text while changing only one row piece", () => {
    const routes = Array.from({ length: 64 }, (_, index) =>
      Object.freeze({
        path: `owner-${index}`,
        handler: Object.freeze({
          kind: "module" as const,
          module: "owner.js",
          export: "owner",
          id: `owner-${index}`,
        }),
        envelope: Object.freeze({ name: `owner-${index}`, effects: Object.freeze([]) }),
        ...nativeModuleProjection(),
        // Only a wholly frozen row is reused; see the mutable-row case below.
        params: Object.freeze([] as string[]),
      }),
    );
    const moduleSource = `export function owner() {}\n// ${"unchanged".repeat(2048)}\n`;
    const first = artifact({
      ...nativeModuleFields(moduleSource, ["owner"], "owner.js"),
      routes,
    });
    const encoded = encodeAcceptedServerArtifact(first);
    const pieces = acceptedServerArtifactPiecesOf(encoded);
    expect(new TextDecoder().decode(encoded)).not.toContain(moduleSource);
    const second = counted(() =>
      encodeAcceptedServerArtifact({ ...first, v: "next", routes: [...routes] }),
    );
    expect(second.counts.get("server-host.artifact-piece-encode.bytes") ?? 0).toBe(0);
    expect(acceptedServerArtifactPiecesOf(second.value)).toEqual(pieces);
    const changed = { ...routes[17]!, path: "owner-changed" };
    const third = counted(() =>
      encodeAcceptedServerArtifact({
        ...first,
        routes: routes.map((route, index) => (index === 17 ? changed : route)),
      }),
    );
    const newPieces = acceptedServerArtifactPiecesOf(third.value).filter(
      (piece) => !pieces.some((old) => old.id === piece.id),
    );
    expect(newPieces).toHaveLength(1);
    expect(third.counts.get("server-host.artifact-piece-encode.bytes")).toBe(
      newPieces[0]!.bytes.length,
    );
    const cold = decodeAcceptedServerArtifact(third.value.slice(), piecesOf(third.value));
    expect(cold.routes[17]).toEqual(changed);
    expect(cold.serverModules?.["owner.js"]).toBe(moduleSource);
    expect(encodeAcceptedServerArtifact(cold)).toEqual(third.value);
    const missing = pieces.find((piece) => new TextDecoder().decode(piece.bytes) === moduleSource)!;
    expect(() =>
      decodeAcceptedServerArtifact(encoded.slice(), (id) =>
        id === missing.id ? undefined : piecesOf(encoded)(id),
      ),
    ).toThrow(AcceptedServerArtifactPieceMissingError);
  });

  it("does not reuse a mutable caller row, including one frozen after mutation", () => {
    const route = {
      path: "before",
      handler: { kind: "module" as const, module: "m.js", export: "m", id: "m" },
      envelope: { name: "mutable", effects: [] },
      ...nativeModuleProjection(),
    };
    const value = artifact({
      ...nativeModuleFields("export function m() {}\n", ["m"], "m.js"),
      routes: [route],
    });
    const first = encodeAcceptedServerArtifact(value);
    route.path = "after";
    Object.freeze(route.handler);
    Object.freeze(route.envelope.effects);
    Object.freeze(route.envelope);
    Object.freeze(route);
    const second = encodeAcceptedServerArtifact(value);
    expect(second).not.toEqual(first);
    expect(decodeAcceptedServerArtifact(second.slice(), piecesOf(second)).routes[0]!.path).toBe(
      "after",
    );
    expect(decodeAcceptedServerArtifact(first.slice(), piecesOf(first)).routes[0]!.path).toBe(
      "before",
    );
  });

  it("refuses text that cannot preserve its exact UTF-16 value through UTF-8 pieces", () => {
    const withModule = (source: string) =>
      artifact(nativeModuleFields(source, ["text"], "text.js"));
    for (const source of ["export const text = '\ud800';", "export const text = '\udfff';"]) {
      expect(() => encodeAcceptedServerArtifact(withModule(source))).toThrow(
        /well-formed Unicode/u,
      );
    }
    const source = "\ufeffexport const text = '\u{10400}';";
    const bytes = encodeAcceptedServerArtifact(withModule(source));
    expect(decodeAcceptedServerArtifact(bytes).serverModules?.["text.js"]).toBe(source);
    expect(
      decodeAcceptedServerArtifact(bytes.slice(), piecesOf(bytes)).serverModules?.["text.js"],
    ).toBe(source);
  });

  it("owns a public root module array before retaining its piece", () => {
    const value = artifact();
    const first = encodeAcceptedServerArtifact(value);
    value.nfProto[0] = 9;
    const second = encodeAcceptedServerArtifact(value);
    expect(second).not.toEqual(first);
    expect(decodeAcceptedServerArtifact(first.slice(), piecesOf(first)).nfProto).toEqual(
      Uint8Array.of(1, 2, 3),
    );
    expect(decodeAcceptedServerArtifact(second.slice(), piecesOf(second)).nfProto).toEqual(
      Uint8Array.of(9, 2, 3),
    );
  });

  it("round-trips the complete minimal VersionArtifact", () => {
    const value = artifact();
    const encoded = encodeAcceptedServerArtifact(value);

    expect(decodeAcceptedServerArtifact(encoded)).toEqual(value);
  });

  it("names the fields accepted bytes carry without decoding them", () => {
    const encoded = encodeAcceptedServerArtifact(artifact());
    const work = counted(() => acceptedServerArtifactFieldsOf(encoded.slice()));
    expect(work.value).toEqual(
      new Set(["emitterAbi", "nfProto", "residue", "routes", "tenantId", "v"]),
    );
    expect(work.counts.get("server-host.artifact-codec-decode") ?? 0).toBe(0);
  });

  it("persists the file-page structure with the image and restores it without a route scan", async () => {
    const row = (
      routeId: string,
      parentId: string | null,
      role: "outlet" | "page" | "layout",
      file: string,
      path: string,
      fullPath: string,
      config = false,
    ) => ({ routeId, parentId, role, file, path, fullPath, config });
    const filePages = Object.freeze({
      revision: 1 as const,
      rootId: "route-root:b3:root",
      directory: "src/routes",
      pages: "files" as const,
      structureVersion: "frs1_b3:structure",
      routes: Object.freeze([
        row("o", null, "outlet", "virtual:file-routes", "/", "/"),
        row("u", "o", "layout", "src/routes/users.tsx", "/users", "/users"),
        row("i", "u", "page", "src/routes/users/[id].tsx", "/:id", "/users/:id", true),
      ]),
    });
    const value = artifact({ filePages });
    const decoded = decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(value));
    expect(decoded.filePages).toEqual(filePages);
    expect(
      Object.isFrozen(decoded.filePages) && Object.isFrozen(decoded.filePages!.routes[1]),
    ).toBe(true);
    const root = await mkdtemp(join(tmpdir(), "karst-file-pages-"));
    try {
      const store = new FsArtifactStore(root);
      await store.publish(decoded);
      const restored = await new FsArtifactStore(root).get(value.tenantId, value.v);
      expect(restored.filePages).toEqual(filePages);
      expect(await releaseImageIdOfArtifact(restored)).toBe(await releaseImageIdOfArtifact(value));
      // The structure is image identity: another page tree is another image.
      expect(
        await releaseImageIdOfArtifact({
          ...value,
          filePages: { ...filePages, routes: filePages.routes.slice(0, 2) },
        }),
      ).not.toBe(await releaseImageIdOfArtifact(value));
      expect(await releaseImageIdOfArtifact(artifact())).not.toBe(
        await releaseImageIdOfArtifact(value),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    for (const [label, broken] of [
      ["extra field", { ...filePages, extra: 1 }],
      ["no outlet first", { ...filePages, routes: filePages.routes.slice(1) }],
      [
        "parent after child",
        { ...filePages, routes: [filePages.routes[0], filePages.routes[2], filePages.routes[1]] },
      ],
      ["repeated id", { ...filePages, routes: [...filePages.routes, filePages.routes[2]] }],
      [
        "relative path",
        { ...filePages, routes: [filePages.routes[0], { ...filePages.routes[1]!, path: "users" }] },
      ],
      [
        "page parent",
        {
          ...filePages,
          routes: [
            ...filePages.routes,
            row("x", "i", "page", "src/routes/x.tsx", "/x", "/users/:id/x"),
          ],
        },
      ],
      [
        "repeated file",
        {
          ...filePages,
          routes: [
            ...filePages.routes,
            row("x", "u", "page", "src/routes/users/[id].tsx", "/x", "/users/x"),
          ],
        },
      ],
      [
        "outlet file",
        {
          ...filePages,
          routes: [
            { ...filePages.routes[0]!, file: "src/routes/index.tsx" },
            ...filePages.routes.slice(1),
          ],
        },
      ],
      [
        "outlet path",
        {
          ...filePages,
          routes: [{ ...filePages.routes[0]!, path: "/x" }, ...filePages.routes.slice(1)],
        },
      ],
      [
        "full path",
        {
          ...filePages,
          routes: [...filePages.routes.slice(0, 2), { ...filePages.routes[2]!, fullPath: "/:id" }],
        },
      ],
      [
        "outside directory",
        {
          ...filePages,
          routes: [filePages.routes[0], { ...filePages.routes[1]!, file: "src/users.tsx" }],
        },
      ],
    ] as const) {
      expect(
        () =>
          decodeAcceptedServerArtifact(
            encodeAcceptedServerArtifact(artifact({ filePages: broken as never })),
          ),
        label,
      ).toThrow(/filePages/u);
    }
  });

  it("persists the HTTP method table with the image and refuses an unbindable entry", async () => {
    const module = "serverModules/app/routes/api/users.js";
    const entry = (method: "GET" | "POST", version: string) => ({
      entryId: `hte1_b3:${method.toLowerCase()}`,
      method,
      path: "/api/users/:id",
      file: "app/routes/api/users/[id].ts",
      export: method,
      binding: {
        executor: "esm" as const,
        module,
        export: method,
        version,
        envelope: {
          name: method,
          effects: [{ kind: "reads" as const, subject: "db.*", tier: "exact" as const }],
        },
        capabilityImports: [],
      },
    });
    const value = artifact({
      ...nativeModuleFields(
        "export function GET() { return 1; }\nexport function POST() { return 2; }",
        ["GET", "POST"],
        module,
      ),
      httpEntries: {
        structureVersion: "hts1_b3:structure",
        entries: [entry("GET", "v1"), entry("POST", "v1")],
      },
    });
    const decoded = decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(value));
    expect(decoded.httpEntries).toEqual(value.httpEntries);
    const root = await mkdtemp(join(tmpdir(), "karst-http-entries-"));
    try {
      const store = new FsArtifactStore(root);
      await store.publish(decoded);
      const restored = await new FsArtifactStore(root).get(value.tenantId, value.v);
      expect(restored.httpEntries).toEqual(value.httpEntries);
      // The table is part of the image identity: a binding-only change is a different image.
      expect(await releaseImageIdOfArtifact(restored)).toBe(await releaseImageIdOfArtifact(value));
      expect(
        await releaseImageIdOfArtifact({
          ...value,
          httpEntries: {
            ...value.httpEntries!,
            entries: [entry("GET", "v2"), value.httpEntries!.entries[1]!],
          },
        }),
      ).not.toBe(await releaseImageIdOfArtifact(value));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(() =>
      encodeAcceptedServerArtifact(
        artifact({
          ...value,
          httpEntries: {
            structureVersion: "hts1_b3:structure",
            entries: [
              {
                ...entry("GET", "v1"),
                binding: { ...entry("GET", "v1").binding, module: "serverModules/absent.js" },
              },
            ],
          },
        }),
      ),
    ).toThrow(/binds a module the image does not carry/u);
    expect(() =>
      encodeAcceptedServerArtifact(
        artifact({
          ...value,
          httpEntries: {
            structureVersion: "hts1_b3:structure",
            entries: [entry("GET", "v1"), entry("GET", "v1")],
          },
        }),
      ),
    ).toThrow(/repeats entry/u);
    expect(() =>
      encodeAcceptedServerArtifact(
        artifact({
          ...value,
          httpEntries: {
            structureVersion: "hts1_b3:structure",
            entries: [{ ...entry("GET", "v1"), binding: null as never }],
          },
        }),
      ),
    ).toThrow(/binding has an invalid field set/u);
    expect(() =>
      encodeAcceptedServerArtifact(
        artifact({
          ...value,
          httpEntries: {
            structureVersion: "hts1_b3:structure",
            entries: [
              {
                ...entry("GET", "v1"),
                binding: { ...entry("GET", "v1").binding, envelope: { name: "GET" } as never },
              },
            ],
          },
        }),
      ),
    ).toThrow(/binding envelope is malformed/u);
    // `commit` is present only as the one non-default mode.
    const withCommit = (commit: unknown) =>
      artifact({
        ...value,
        httpEntries: {
          structureVersion: "hts1_b3:structure",
          entries: [
            { ...entry("GET", "v1"), binding: { ...entry("GET", "v1").binding, commit } as never },
          ],
        },
      });
    expect(
      decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(withCommit("autocommit")))
        .httpEntries?.entries[0]?.binding.commit,
    ).toBe("autocommit");
    expect(() => encodeAcceptedServerArtifact(withCommit("transaction"))).toThrow(
      /binding has an invalid field set/u,
    );
    // A file-pages route file that is also a page marks its entries `page: true`, and only `true`.
    const page = {
      structureVersion: "hts1_b3:structure",
      entries: [{ ...entry("GET", "v1"), page: true as const }],
    };
    expect(
      decodeAcceptedServerArtifact(
        encodeAcceptedServerArtifact(artifact({ ...value, httpEntries: page })),
      ).httpEntries,
    ).toEqual(page);
    expect(() =>
      encodeAcceptedServerArtifact(
        artifact({
          ...value,
          httpEntries: { ...page, entries: [{ ...page.entries[0]!, page: false as never }] },
        }),
      ),
    ).toThrow();
  });

  it("preserves admitted binary asset MIME and bytes", () => {
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const woff = new Uint8Array(44);
    woff.set(new TextEncoder().encode("wOFF"));
    new DataView(woff.buffer).setUint32(8, woff.byteLength);
    const assets = [
      { path: "assets/logo.png", contentType: "image/png" as const, bytes: png },
      { path: "assets/brand.woff", contentType: "font/woff" as const, bytes: woff },
    ].map(({ path, contentType, bytes }) =>
      Object.freeze({
        path,
        contentType,
        bytesBase64: Buffer.from(bytes).toString("base64"),
        contentId: hashCanonicalId("b3:", bytes),
      }),
    );
    const value = artifact({ assets });

    expect(decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(value)).assets).toEqual(
      assets,
    );
  });

  it("resolves references one nesting level below the artifact and refuses a deeper one unread", () => {
    const piece = (text: string) => {
      const bytes = new TextEncoder().encode(text);
      return { id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes };
    };
    const leaf = piece('{"leaf":"nesting-level-3"}');
    const statement = piece(`{"statement":{"$piece":"${leaf.id}"}}`);
    const file = piece(`{"file":{"$piece":"${statement.id}"}}`);
    const read: string[] = [];
    const pieceOf = (id: `b3:${string}`) => {
      read.push(id);
      return [leaf, statement, file].find((entry) => entry.id === id)?.bytes;
    };
    expect(() => decodeArtifactJsonValue({ files: [{ $piece: file.id }] }, pieceOf)).toThrow(
      "accepted server artifact piece reference is invalid",
    );
    expect(read).toEqual([file.id, statement.id]);
    // One level resolves: the file piece's statement holds no reference.
    const plain = piece('{"statement":"nesting-level-2"}');
    const plainFile = piece(`{"file":{"$piece":"${plain.id}"}}`);
    expect(
      decodeArtifactJsonValue(
        { files: [{ $piece: plainFile.id }] },
        (id) => [plain, plainFile].find((entry) => entry.id === id)?.bytes,
      ),
    ).toEqual({ files: [{ file: { statement: "nesting-level-2" } }] });
  });

  it("records decoded byte-free values deeply frozen so the freeze check skips its walk", () => {
    const piece = (text: string) => {
      const bytes = new TextEncoder().encode(text);
      return { id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes };
    };
    const plain = piece('{"rows":[{"name":"a"}]}');
    const withBytes = piece('{"blob":{"$bytes":"00ff"},"name":"b"}');
    const decoded = decodeArtifactJsonValue(
      { plain: { $piece: plain.id }, mixed: { $piece: withBytes.id }, list: [1, { k: "v" }] },
      (id) => [plain, withBytes].find((entry) => entry.id === id)?.bytes,
    ) as Record<string, Record<string, unknown>>;
    // Recorded at decode, before any freeze check: `isDeepFrozenData` returns without a walk.
    expect(knownDeepFrozenData(decoded.plain!)).toBe(true);
    expect(knownDeepFrozenData(decoded.list!)).toBe(true);
    expect(isDeepFrozenData(decoded.plain)).toBe(true);
    // A byte array cannot be frozen: its holders and the root stay unrecorded and are refused.
    expect(knownDeepFrozenData(decoded.mixed!)).toBe(false);
    expect(knownDeepFrozenData(decoded)).toBe(false);
    expect(isDeepFrozenData(decoded.mixed)).toBe(false);
    expect(isDeepFrozenData(decoded)).toBe(false);

    // A value built outside the decoder is walked: recorded only once the walk proves it frozen.
    const handBuilt = Object.freeze({ rows: Object.freeze([Object.freeze({ name: "a" })]) });
    expect(knownDeepFrozenData(handBuilt)).toBe(false);
    expect(isDeepFrozenData(handBuilt)).toBe(true);
    expect(knownDeepFrozenData(handBuilt)).toBe(true);
    // An unfrozen copy of a decoded value, or one holding an unfrozen child, is refused.
    const copy = { ...decoded.plain };
    expect(isDeepFrozenData(copy)).toBe(false);
    const unfrozenChild = Object.freeze({ rows: [Object.freeze({ name: "a" })] });
    expect(isDeepFrozenData(unfrozenChild)).toBe(false);
    expect(knownDeepFrozenData(unfrozenChild)).toBe(false);
  });

  it("names each asset by its piece id and encodes an unchanged asset once", () => {
    const asset = (path: string, text: string) => {
      const bytes = Buffer.from(text, "utf8");
      return {
        path,
        contentType: "text/javascript" as const,
        bytesBase64: bytes.toString("base64"),
        contentId: hashCanonicalId("b3:", bytes),
      };
    };
    const library = asset("m/library.js", `export const library = "${"x".repeat(4096)}";`);
    const first = artifact({
      v: "asset-pieces-1",
      assets: [library, asset("m/page.js", "export const page = 1;")],
    });
    const encoded = encodeAcceptedServerArtifact(first);
    const text = new TextDecoder().decode(encoded);
    const pieces = acceptedServerArtifactPiecesOf(encoded);

    // The artifact holds two references; the asset bytes live only in the pieces.
    expect(pieces).toHaveLength(3);
    expect(text).not.toContain(library.bytesBase64);
    for (const piece of pieces.slice(0, 2)) {
      expect(piece.id).toBe(hashCanonicalId("b3:", piece.bytes));
      expect(text).toContain(`{"$piece":"${piece.id}"}`);
    }
    expect(new TextDecoder().decode(pieces[0]!.bytes)).toBe(
      canonicalAcceptedServerArtifactPieceJson(library),
    );

    // Bytes from storage decode with their pieces to the same assets, in the same order and with
    // the same property order (both feed the served layout).
    const stored = Uint8Array.from(encoded);
    expect(() => decodeAcceptedServerArtifact(stored, () => undefined)).toThrow(
      AcceptedServerArtifactPieceMissingError,
    );
    const decoded = decodeAcceptedServerArtifact(stored, acceptedServerArtifactPieceSource(pieces));
    expect(decoded.assets).toEqual(first.assets);
    expect(decoded.assets!.map((entry) => Object.keys(entry))).toEqual([
      ["bytesBase64", "contentId", "contentType", "path"],
      ["bytesBase64", "contentId", "contentType", "path"],
    ]);
    expect(acceptedServerArtifactPieceIdsOfArtifact(decoded)).toEqual(
      new Set(pieces.map((piece) => piece.id)),
    );

    // The next revision changes one asset: the unchanged one keeps its piece and is not encoded again.
    const second = artifact({
      v: "asset-pieces-2",
      assets: [{ ...library }, asset("m/page.js", "export const page = 2;")],
    });
    const next = counted(() => encodeAcceptedServerArtifact(second));
    const nextPieces = acceptedServerArtifactPiecesOf(next.value);
    expect(nextPieces[0]).toBe(pieces[0]);
    expect(nextPieces[1]!.id).not.toBe(pieces[1]!.id);
    expect(next.counts.get("server-host.artifact-piece-encode.bytes")).toBe(
      nextPieces[1]!.bytes.byteLength,
    );

    // An asset that declares a known identity over other bytes gets its own piece.
    const forged = artifact({
      v: "asset-pieces-3",
      assets: [{ ...library, bytesBase64: Buffer.from("other").toString("base64") }],
    });
    expect(() => encodeAcceptedServerArtifact(forged)).toThrow(
      AcceptedServerArtifactAdmissionError,
    );
    expect(
      acceptedServerArtifactPiecesOf(
        encodeAcceptedServerArtifact(artifact({ v: "asset-pieces-4", assets: [library] })),
      )[0],
    ).toEqual(pieces[0]);
  });

  it("gives an asset with debug descriptors and the same asset without them their own pieces", () => {
    const bytes = Buffer.from("export const island = 1;\n", "utf8");
    const plain = {
      path: `m/b3-${"c".repeat(32)}.js`,
      contentType: "text/javascript" as const,
      bytesBase64: bytes.toString("base64"),
      contentId: hashCanonicalId("b3:", bytes),
    };
    const described = {
      ...plain,
      clientDebugArtifacts: [
        {
          kind: "source" as const,
          url: `/m/debug/p-./sources/b3-${"d".repeat(32)}/src/Island.tsx`,
          hash: `b3:${"d".repeat(32)}` as const,
        },
      ],
    };
    const first = encodeAcceptedServerArtifact(
      artifact({ v: "asset-debug-1", assets: [described] }),
    );
    expect(decodeAcceptedServerArtifact(Uint8Array.from(first), piecesOf(first)).assets).toEqual([
      described,
    ]);

    // The same path, type and bytes without descriptors is another asset, whichever was encoded first.
    const second = encodeAcceptedServerArtifact(
      artifact({ v: "asset-debug-2", assets: [{ ...plain }] }),
    );
    expect(acceptedServerArtifactPiecesOf(second)[0]!.id).toBe(
      acceptedServerArtifactPieceOf(plain).id,
    );
    expect(decodeAcceptedServerArtifact(Uint8Array.from(second), piecesOf(second)).assets).toEqual([
      plain,
    ]);
  });

  it("erases object insertion order before addressing", () => {
    const first = artifact({
      carrier: { path: "app/main.tsx", moduleId: "module-1" },
    });
    const second: VersionArtifact = {
      nfProto: Uint8Array.from(first.nfProto),
      residue: [],
      routes: [],
      emitterAbi: first.emitterAbi,
      tenantId: first.tenantId,
      carrier: { moduleId: "module-1", path: "app/main.tsx" },
      v: first.v,
    };

    expect(encodeAcceptedServerArtifact(first)).toEqual(encodeAcceptedServerArtifact(second));
  });

  it("splices retained part encodings into the same canonical bytes", async () => {
    const value = await linkedServerOperationArtifact({
      v: "pieces-version-1",
      tenantId: "tenant-pieces",
      functionName: "hello",
      pins: { programId: "program:pieces", activationId: "activation:pieces" },
    });
    const pieces = new Map<object, ReturnType<typeof acceptedServerArtifactPieceOf> | string>([
      ...value.canonicalProject!.files.flatMap((file) =>
        file.module.children.map(
          (statement) => [statement, acceptedServerArtifactPieceOf(statement)] as const,
        ),
      ),
      ...value.serverOperations!.map(
        (row) => [row, canonicalAcceptedServerArtifactPieceJson(row)] as const,
      ),
    ]);

    expect(encodeAcceptedServerArtifact(value, pieces)).toEqual(
      encodeAcceptedServerArtifact(value),
    );
  });

  it("names each canonical project file by its piece id, and each file names its statements", async () => {
    const value = await nfArtifact({
      v: "pieces-version-2",
      tenantId: "tenant-pieces",
      source: `export function hello() { "use server"; return 1; }\nconst unused = 2;`,
    });
    const encoded = encodeAcceptedServerArtifact(value);
    const text = new TextDecoder().decode(encoded);
    const pieces = acceptedServerArtifactPiecesOf(encoded);
    const files = value.canonicalProject!.files;
    const modules = files.map((file) => file.module);
    const statements = modules.flatMap((module) => module.children);
    expect(statements.length).toBeGreaterThan(modules.length);
    const pieceText = (id: string) =>
      new TextDecoder().decode(pieces.find((piece) => piece.id === id)!.bytes);
    const envelope = JSON.parse(text) as {
      artifact: { canonicalProject: { files: unknown } };
    };
    const fileIds = (
      chunkedElements(encoded, envelope.artifact.canonicalProject.files) as { $piece: string }[]
    ).map((file) => file.$piece);
    for (const file of files) {
      // The artifact's file list names the file; the file piece holds the module root and its
      // references.
      const fileId = fileIds.find((id) =>
        pieceText(id).includes(`"path":${JSON.stringify(file.path)}`),
      );
      expect(fileId).toBeDefined();
      const fileText = pieceText(fileId!);
      expect(fileId).toBe(hashCanonicalId("b3:", new TextEncoder().encode(fileText)));
      expect(fileText).toContain(`"id":${JSON.stringify(file.module.id)}`);
      expect(text).not.toContain(`"id":${JSON.stringify(file.module.id)}`);
      for (const statement of file.module.children) {
        const piece = acceptedServerArtifactPieceOf(statement);
        expect(piece.id).toBe(hashCanonicalId("b3:", piece.bytes));
        expect(new TextDecoder().decode(piece.bytes)).toBe(
          canonicalAcceptedServerArtifactPieceJson(statement),
        );
        expect(pieces).toContainEqual(piece);
        // Statement text lives only in its piece; its reference only in its file's piece.
        expect(fileText).toContain(`{"$piece":"${piece.id}"}`);
        expect(text).not.toContain(`{"$piece":"${piece.id}"}`);
        expect(fileText).not.toContain(canonicalAcceptedServerArtifactPieceJson(statement));
      }
    }

    // Bytes from storage need their pieces; a missing piece or other bytes under its id refuse.
    const stored = Uint8Array.from(encoded);
    expect(() => decodeAcceptedServerArtifact(stored)).toThrow(/reference is invalid/u);
    expect(() => decodeAcceptedServerArtifact(stored, () => undefined)).toThrow(
      AcceptedServerArtifactPieceMissingError,
    );
    expect(() =>
      decodeAcceptedServerArtifact(stored, () => new TextEncoder().encode("{}")),
    ).toThrow(/differs from its bytes/u);
    // A file piece whose statement piece is absent refuses.
    const read = pieces.map((piece) => ({ id: piece.id, bytes: Uint8Array.from(piece.bytes) }));
    const statementId = acceptedServerArtifactPieceOf(statements[0]!).id;
    expect(() =>
      decodeAcceptedServerArtifact(
        Uint8Array.from(encoded),
        acceptedServerArtifactPieceSource(read.filter((piece) => piece.id !== statementId)),
      ),
    ).toThrow(AcceptedServerArtifactPieceMissingError);
    // Pieces read from storage are verified once, then reused with their bytes.
    const fresh = pieces.map((piece) => ({ id: piece.id, bytes: Uint8Array.from(piece.bytes) }));
    const first = counted(() =>
      decodeAcceptedServerArtifact(stored, acceptedServerArtifactPieceSource(fresh)),
    );
    expect(first.value.canonicalProject).toEqual(value.canonicalProject);
    expect(first.counts.get("server-host.artifact-piece-verify.bytes")).toBe(
      fresh.reduce((sum, piece) => sum + piece.bytes.byteLength, 0),
    );
    const again = counted(() =>
      decodeAcceptedServerArtifact(
        Uint8Array.from(encoded),
        acceptedServerArtifactPieceSource(fresh),
      ),
    );
    expect(again.counts.get("server-host.artifact-piece-verify.bytes") ?? 0).toBe(0);
    expect(again.value.canonicalProject!.files[0]!.module.children[0]).toBe(
      first.value.canonicalProject!.files[0]!.module.children[0],
    );

    // Each file has one encoding: the file written inline in its list, or a statement written
    // inline in its file piece, decodes to the same value but is not canonical.
    const fileRefs = chunkedElements(encoded, envelope.artifact.canonicalProject.files);
    const firstFile = JSON.parse(pieceText(fileIds[0]!)) as { module: { children: unknown[] } };
    const inlineFileList = chunkedList([firstFile, ...fileRefs.slice(1)]);
    const inlineFile = structuredClone(envelope);
    inlineFile.artifact.canonicalProject.files = inlineFileList.list;
    const inlineStatementFile = structuredClone(firstFile);
    const firstStatementId = (firstFile.module.children[0] as { $piece: string }).$piece;
    inlineStatementFile.module.children[0] = JSON.parse(pieceText(firstStatementId));
    const inlineStatementBytes = new TextEncoder().encode(
      canonicalAcceptedServerArtifactPieceJson(inlineStatementFile),
    );
    const inlineStatementId = hashCanonicalId("b3:", inlineStatementBytes);
    const inlineStatementList = chunkedList([{ $piece: inlineStatementId }, ...fileRefs.slice(1)]);
    const inlineStatement = structuredClone(envelope);
    inlineStatement.artifact.canonicalProject.files = inlineStatementList.list;
    const source = acceptedServerArtifactPieceSource([
      ...fresh,
      ...inlineFileList.pieces,
      ...inlineStatementList.pieces,
      { id: inlineStatementId, bytes: inlineStatementBytes },
    ]);
    for (const forged of [inlineFile, inlineStatement]) {
      expect(() =>
        decodeAcceptedServerArtifact(
          new TextEncoder().encode(canonicalAcceptedServerArtifactPieceJson(forged)),
          source,
        ),
      ).toThrow(/not canonical/u);
    }
  });

  it("refuses a chunked list whose valid chunks are not the canonical cut", async () => {
    const value = await nfArtifact({
      v: "chunks-version-1",
      tenantId: "tenant-chunks",
      source: `export function hello() { "use server"; return 1; }`,
      additionalSources: Array.from({ length: 64 }, (_, index) => ({
        path: `app/f${index}.ts`,
        source: `export const x${index} = ${index};\n`,
      })),
    });
    const encoded = encodeAcceptedServerArtifact(value);
    const envelope = JSON.parse(new TextDecoder().decode(encoded)) as {
      artifact: { canonicalProject: { files: { $chunks: `b3:${string}`[] } } };
    };
    const ids = envelope.artifact.canonicalProject.files.$chunks;
    expect(ids.length).toBeGreaterThan(1);
    // Two adjacent chunks merged into one well-formed piece: the same elements, another cut.
    const elements = chunkedElements(encoded, { $chunks: ids.slice(0, 2) });
    const merged = new TextEncoder().encode(
      `[${elements.map((element) => canonicalAcceptedServerArtifactPieceJson(element as object)).join(",")}]`,
    );
    const mergedId = hashCanonicalId("b3:", merged);
    envelope.artifact.canonicalProject.files.$chunks = [mergedId, ...ids.slice(2)];
    expect(() =>
      decodeAcceptedServerArtifact(
        new TextEncoder().encode(canonicalAcceptedServerArtifactPieceJson(envelope)),
        (id) => (id === mergedId ? merged : piecesOf(encoded)(id)),
      ),
    ).toThrow(/not canonical/u);
  });

  it("encodes, stores and decodes only the statement an edit changes", async () => {
    // Every derivation issues new nodes; an unchanged statement keeps its piece by content id.
    const source = (body: string) =>
      [
        `export function statementCacheA() { "use server"; return 1; }`,
        `function statementCacheB() { return ${body}; }`,
        `export function statementCacheC() { "use server"; return statementCacheB(); }`,
      ].join("\n");
    const derive = (body: string) =>
      nfArtifact({ v: `statements-${body}`, tenantId: "tenant-statements", source: source(body) });
    const moduleOf = (value: VersionArtifact) =>
      value.canonicalProject!.files.find((file) => file.path === "app/linked.tsx")!.module;
    const before = await derive("2");
    const after = await derive("3");
    const [prior, next] = [moduleOf(before), moduleOf(after)];
    expect(next.children).toHaveLength(prior.children.length);
    const changed = next.children.filter(
      (statement, at) => statement.id !== prior.children[at]!.id,
    ).length;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThan(next.children.length);

    // Encode: only the changed statements are encoded again.
    const first = encodeAcceptedServerArtifact(before);
    const second = counted(() => encodeAcceptedServerArtifact(after));
    expect(second.counts.get("server-host.artifact-piece-statement.encoded")).toBe(changed);
    const idsOf = (module: typeof next) =>
      module.children.map((statement) => acceptedServerArtifactPieceOf(statement).id);
    const [priorIds, nextIds] = [idsOf(prior), idsOf(next)];
    nextIds.forEach((id, at) =>
      expect(id === priorIds[at]).toBe(next.children[at]!.id === prior.children[at]!.id),
    );

    // Store: content-addressed storage keeps each piece once; the edit adds only the changed
    // statements' pieces (beside the rows and module text the new version stamps).
    const storage = new Map<string, Uint8Array>();
    const store = (bytes: Uint8Array): readonly `b3:${string}`[] => {
      const added = acceptedServerArtifactPiecesOf(bytes).filter((piece) => !storage.has(piece.id));
      for (const piece of added) storage.set(piece.id, Uint8Array.from(piece.bytes));
      return added.map((piece) => piece.id);
    };
    const fromStorage = (id: string) => storage.get(id);
    store(first);
    const added = store(second.value);
    expect(added.filter((id) => nextIds.includes(id))).toHaveLength(changed);
    // Of the canonical project's file pieces, only the edited file's is new.
    const fileIds = (bytes: Uint8Array) =>
      (
        chunkedElements(
          bytes,
          (
            JSON.parse(new TextDecoder().decode(bytes)) as {
              artifact: { canonicalProject: { files: unknown } };
            }
          ).artifact.canonicalProject.files,
        ) as { $piece: `b3:${string}` }[]
      ).map((file) => file.$piece);
    const [priorFiles, nextFiles] = [fileIds(first), fileIds(second.value)];
    expect(nextFiles.filter((id) => !priorFiles.includes(id))).toHaveLength(1);
    expect(added.filter((id) => nextFiles.includes(id))).toHaveLength(1);

    // Decode: the stored bytes give deep-equal values, and the second decode verifies only the
    // pieces the edit added and keeps the decoded value of every unchanged statement.
    const decodedBefore = decodeAcceptedServerArtifact(Uint8Array.from(first), fromStorage);
    expect(decodedBefore.canonicalProject).toEqual(before.canonicalProject);
    const decodedAfter = counted(() =>
      decodeAcceptedServerArtifact(Uint8Array.from(second.value), fromStorage),
    );
    expect(decodedAfter.value.canonicalProject).toEqual(after.canonicalProject);
    expect(decodedAfter.counts.get("server-host.artifact-piece-verify.bytes")).toBe(
      added.reduce((sum, id) => sum + storage.get(id)!.byteLength, 0),
    );
    const [decodedPrior, decodedNext] = [moduleOf(decodedBefore), moduleOf(decodedAfter.value)];
    decodedNext.children.forEach((statement, at) =>
      expect(statement === decodedPrior.children[at]).toBe(nextIds[at] === priorIds[at]),
    );
    // A second derivation of the same source encodes to the same bytes and ids.
    const rederived = encodeAcceptedServerArtifact(await derive("3"));
    expect(rederived).toEqual(second.value);
  });

  it("reopens a checkpoint whose operation pins are artifact-level, on disk too", async () => {
    const value = await linkedServerOperationArtifact({
      v: "pinned-version-1",
      tenantId: "tenant-pinned",
      functionName: "hello",
      pins: { programId: "program:pinned", activationId: "activation:pinned" },
    });
    const encoded = encodeAcceptedServerArtifact(value);
    // A fresh copy of the bytes decodes through the codec, not the encoder's retained copy.
    const decoded = decodeAcceptedServerArtifact(Uint8Array.from(encoded), piecesOf(encoded));

    expect(decoded.operationPins).toEqual({
      programId: "program:pinned",
      activationId: "activation:pinned",
    });
    expect(decoded.serverOperations!.every((row) => !("pins" in (row.contract as object)))).toBe(
      true,
    );
    expect(encodeAcceptedServerArtifact(decoded)).toEqual(encoded);
    const root = await mkdtemp(join(tmpdir(), "karst-operation-pins-"));
    try {
      await new FsArtifactStore(root).publish(decoded);
      const restored = await new FsArtifactStore(root).get(value.tenantId, value.v);
      expect(restored.operationPins).toEqual(decoded.operationPins);
      expect(await releaseImageIdOfArtifact(restored)).toBe(
        await releaseImageIdOfArtifact(decoded),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("admits once, at encoding: a row with pins of its own refuses there, and canonical bytes decode", async () => {
    const value = await linkedServerOperationArtifact({
      v: "row-pins-version-1",
      tenantId: "tenant-row-pins",
      functionName: "hello",
      pins: { programId: "program:row", activationId: "activation:row" },
    });
    const pinned = {
      ...value,
      serverOperations: value.serverOperations!.map((row, index) =>
        index === 0
          ? {
              ...row,
              contract: {
                ...(row.contract as object),
                pins: { activationId: "activation:row", programId: "program:row" },
              },
            }
          : row,
      ),
    } as VersionArtifact;
    let refused: unknown;
    try {
      encodeAcceptedServerArtifact(pinned);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(AcceptedServerArtifactAdmissionError);
    expect(
      (refused as AcceptedServerArtifactAdmissionError).failures.map((failure) => failure.message),
    ).toEqual([expect.stringContaining("contract-unknown-key")]);

    // Decoding stored bytes checks their canonical form and runs no admission: such a row in
    // canonical bytes decodes, and only its content id, which differs from the accepted id the
    // reader holds, tells it apart from the accepted artifact.
    const encoded = encodeAcceptedServerArtifact(value);
    const envelope = JSON.parse(new TextDecoder().decode(encoded)) as {
      artifact: { serverOperations: unknown };
    };
    const rows = chunkedElements(encoded, envelope.artifact.serverOperations) as {
      $piece: string;
    }[];
    const id = rows[0]!.$piece;
    const part = acceptedServerArtifactPiecesOf(encoded).find((piece) => piece.id === id)!;
    const row = JSON.parse(new TextDecoder().decode(part.bytes));
    row.contract.pins = { activationId: "activation:row", programId: "program:row" };
    const changed = new TextEncoder().encode(canonicalAcceptedServerArtifactPieceJson(row));
    const changedId = hashCanonicalId("b3:", changed);
    const list = chunkedList([{ $piece: changedId }, ...rows.slice(1)]);
    envelope.artifact.serverOperations = list.list;
    const bytes = new TextEncoder().encode(canonicalAcceptedServerArtifactPieceJson(envelope));
    const chunks = acceptedServerArtifactPieceSource(list.pieces);
    const work = counted(() =>
      decodeAcceptedServerArtifact(
        bytes,
        (piece) => chunks(piece) ?? (piece === changedId ? changed : piecesOf(encoded)(piece)),
      ),
    );
    expect(work.counts.get("server-host.admit-preview-artifact") ?? 0).toBe(0);
    expect(hashCanonicalId("b3:", bytes)).not.toBe(hashCanonicalId("b3:", encoded));
  });

  it("retains the interpreted server record id and canonical project; carries no interpreted rows", async () => {
    const value = await nfArtifact({
      v: "linked-version-1",
      tenantId: "tenant-linked",
      source: `export function hello() { "use server"; return 1; }`,
    });
    const decoded = decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(value));

    expect(decoded.serverRecordId).toBe(value.serverRecordId);
    expect(decoded.canonicalProject).toEqual(value.canonicalProject);
    expect(decoded.routes).toEqual([]);
    expect(Object.hasOwn(decoded, "linkedNf")).toBe(false);
    expect(decoded.serverModules).toEqual(value.serverModules);
    expect(decoded.carrier).toEqual(value.carrier);
    expect(decoded.nfProto).toEqual(value.nfProto);
  });

  it("carries server module re-import facts and refuses facts naming no authored module", async () => {
    const base = await nfArtifact({
      v: "linked-version-1",
      tenantId: "tenant-linked",
      source: `export function hello() { "use server"; return 1; }`,
      serverModules: { "app/extra.js": "export const x = 1;\n" },
    });
    const value = {
      ...base,
      serverModuleFacts: {
        "app/extra.js": {
          imports: [],
          loadEffects: false,
          topLevelState: true,
          foreignWrites: true,
        },
      },
    };
    expect(
      decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(value)).serverModuleFacts,
    ).toEqual(value.serverModuleFacts);

    const malformed = {
      ...value,
      serverModuleFacts: {
        "app/missing.js": {
          imports: [],
          loadEffects: false,
          topLevelState: false,
          foreignWrites: false,
        },
      },
    };
    expect(() => encodeAcceptedServerArtifact(malformed)).toThrow(/not an authored server module/);
  });

  it("refuses malformed module projections instead of coercing them", () => {
    const malformed = artifact({
      serverModules: { "app/server.js": 42 as unknown as string },
      serverPackages: [],
      serverTableEntities: {},
    });

    expect(() => encodeAcceptedServerArtifact(malformed)).toThrow(/serverModules values/);
  });

  it("records the dependency identity exactly when server packages are linked", async () => {
    const linked = await nfArtifact({
      v: "linked-version-1",
      tenantId: "tenant-linked",
      source: `export function hello() { "use server"; return 1; }`,
      serverPackages: ["zod"],
    });
    expect(linked.serverPackageIdentity).toBeDefined();
    expect(
      decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(linked)).serverPackageIdentity,
    ).toBe(linked.serverPackageIdentity);
    const { serverPackageIdentity: _identity, ...unnamed } = linked;
    expect(() => encodeAcceptedServerArtifact(unnamed)).toThrow(
      /serverPackageIdentity must be present exactly when serverPackages is non-empty/u,
    );
    expect(() =>
      encodeAcceptedServerArtifact({
        ...unnamed,
        serverPackages: [],
        serverPackageIdentity: "b3:x",
      }),
    ).toThrow(/serverPackageIdentity must be present/u);
  });

  it("keeps root module bytes out of line and refuses missing, substituted and inline bodies", () => {
    const value = artifact();
    const encoded = encodeAcceptedServerArtifact(value);
    const text = new TextDecoder().decode(encoded);
    const [piece] = acceptedServerArtifactPiecesOf(encoded);
    expect(piece!.bytes).toEqual(value.nfProto);
    expect(text).toContain(`"nfProto":{"$blob":"${piece!.id}"}`);
    expect(() => decodeAcceptedServerArtifact(encoded.slice(), () => undefined)).toThrow(
      AcceptedServerArtifactPieceMissingError,
    );
    expect(() => decodeAcceptedServerArtifact(encoded.slice(), () => Uint8Array.of(9))).toThrow(
      /differs from its bytes/u,
    );
    const read = value.nfProto.slice();
    const cold = counted(() => decodeAcceptedServerArtifact(encoded.slice(), () => read));
    expect(cold.value.nfProto).toBe(read);
    expect(cold.counts.get("server-host.artifact-piece-verify.bytes")).toBe(read.length);
    const warm = counted(() => decodeAcceptedServerArtifact(encoded.slice(), () => read));
    expect(warm.counts.get("server-host.artifact-piece-verify.bytes") ?? 0).toBe(0);
    const file = Buffer.from(value.nfProto);
    const fromFile = decodeAcceptedServerArtifact(encoded.slice(), () => file).nfProto;
    expect(Object.getPrototypeOf(fromFile)).toBe(Uint8Array.prototype);
    expect(fromFile.buffer).toBe(file.buffer);
    const inline = text.replace(`{"$blob":"${piece!.id}"}`, '{"$bytes":"010203"}');
    expect(() => decodeAcceptedServerArtifact(new TextEncoder().encode(inline))).toThrow(
      /not canonical/u,
    );
    const next = counted(() => encodeAcceptedServerArtifact({ ...value, v: "served-version-2" }));
    expect(acceptedServerArtifactPiecesOf(next.value)).toEqual([piece]);
    expect(next.counts.get("server-host.artifact-blob-hash.bytes") ?? 0).toBe(0);
    for (const field of ["nfProto", "nativeSolidDataOperations", "uiArtifact"] as const) {
      expect(() =>
        encodeAcceptedServerArtifact({ ...value, [field]: [1, 2, 255] as unknown as Uint8Array }),
      ).toThrow(`accepted server artifact.${field} must be bytes`);
    }
  });

  it("skips admission only for bytes whose id is the accepted id, and hashes them once", () => {
    const value = artifact({ v: "accepted-id" });
    const accepted = encodeAcceptedServerArtifactWithId(value, undefined);
    expect(accepted.id).toBe(hashCanonicalId("b3:", accepted.bytes));

    const admissions = (run: { readonly counts: Map<string, number> }) =>
      run.counts.get("server-host.admit-preview-artifact") ?? 0;
    const matched = counted(() =>
      encodeAcceptedServerArtifactWithId(value, undefined, accepted.id),
    );
    expect(admissions(matched)).toBe(0);
    expect(matched.value.id).toBe(accepted.id);
    expect(matched.value.bytes).toEqual(accepted.bytes);
    // The decode copy stays, recorded as a decode of these bytes records it.
    const decoded = counted(() => decodeAcceptedServerArtifact(matched.value.bytes));
    expect(decoded.counts.get("server-host.artifact-codec-decode") ?? 0).toBe(0);
    expect(decoded.counts.get("server-host.artifact-codec-decode.reused")).toBe(1);
    expect(previewAdmissionOf(decoded.value)).toBe(
      previewAdmissionOf(decodeAcceptedServerArtifact(accepted.bytes)),
    );

    const otherId = hashCanonicalId("b3:", new TextEncoder().encode("another artifact"));
    const mismatched = counted(() => encodeAcceptedServerArtifactWithId(value, undefined, otherId));
    expect(admissions(mismatched)).toBe(1);
    expect(mismatched.value.id).toBe(accepted.id);
    expect(admissions(counted(() => encodeAcceptedServerArtifactWithId(value, undefined)))).toBe(1);

    const refused = artifact({
      assets: [
        {
          path: "assets/forged.js",
          contentType: "text/javascript",
          contentId: otherId,
          bytesBase64: Buffer.from("forged").toString("base64"),
        },
      ],
    });
    expect(() => encodeAcceptedServerArtifactWithId(refused, undefined, otherId)).toThrow(
      AcceptedServerArtifactAdmissionError,
    );
  });

  it("refuses a tampered or noncanonical retained byte sequence", () => {
    const encoded = encodeAcceptedServerArtifact(artifact());
    const tampered = Uint8Array.from(encoded);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    expect(() => decodeAcceptedServerArtifact(tampered)).toThrow(/canonical JSON|canonical/);

    const padded = Uint8Array.from([...encoded, 0x20]);
    expect(() => decodeAcceptedServerArtifact(padded, piecesOf(encoded))).toThrow(/canonical/);
  });

  it("refuses an unsupported codec revision", () => {
    const encoded = new TextDecoder().decode(encodeAcceptedServerArtifact(artifact()));
    // An earlier revision is refused, not converted.
    const unsupported = encoded.replace(
      `"revision":${ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION},`,
      '"revision":6,',
    );
    expect(unsupported).not.toBe(encoded);

    expect(() => decodeAcceptedServerArtifact(new TextEncoder().encode(unsupported))).toThrow(
      /unsupported/,
    );
  });
});
