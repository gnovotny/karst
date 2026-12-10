import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
} from "@karst/atlas";
import {
  acceptedServerArtifactPiecesOf,
  encodeAcceptedServerArtifact,
} from "../src/accepted-artifact-codec.js";
import type { AssetEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import {
  HostContent,
  decodeIssuerProductionDeployArtifact,
  encodeProductionDeployArtifactReferences,
} from "../src/production-deploy-artifact.js";
import { nfArtifact } from "./fixtures/nf.js";

// @isolated-worker: derives each cold result in a fresh module graph (`vi.resetModules`) and
// asserts exact counts on the process-global work sink.

// The host decodes a candidate line against the content it holds. What it reuses from earlier
// decodes: a piece's decoded value (by its verified byte array), a native-data module part's
// admitted rows (by its admitted token), the whole accepted artifact (same bytes, every read
// answered by the identical array or token), and the serving artifact (same accepted artifact,
// same asset entries). Each shape below is decoded warm and compared with a cold decode: the same
// accepted bytes and assets, all inline, into an empty store of a fresh instance of the modules.

type Deploy = typeof import("../src/production-deploy-artifact.js");
type Image = typeof import("../src/artifact-image.js");
let coldDeploy: Deploy;
let coldImage: Image;

async function counted<T>(
  run: () => T | Promise<T>,
): Promise<{ readonly value: T; readonly counts: Map<string, number> }> {
  const counts = new Map<string, number>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: await run(), counts };
  } finally {
    delete global.__karstWorkSinkV1;
  }
}

function asset(path: string, text: string): AssetEntry {
  return Object.freeze({
    path,
    contentType: "text/javascript" as const,
    bytesBase64: Buffer.from(text).toString("base64"),
    contentId: hashCanonicalId("b3:", Buffer.from(text)),
  });
}

interface Wire {
  artifactBase64: string;
  pieces: Array<Record<string, unknown>>;
  assets: Array<Record<string, unknown>>;
}

/** The revision-4 line of accepted artifact bytes and `assets` against the host's `base`. */
function lineOf(
  accepted: Uint8Array,
  assets: readonly AssetEntry[],
  base: ReadonlySet<string> = new Set(),
): { readonly wire: Wire; readonly ids: ReadonlySet<string> } {
  const { wire, ids } = encodeProductionDeployArtifactReferences(
    Buffer.from(accepted).toString("base64"),
    acceptedServerArtifactPiecesOf(accepted).map((piece) => ({
      id: piece.id,
      bytesBase64: () => Buffer.from(piece.bytes).toString("base64"),
    })),
    assets,
    base,
  );
  return { wire: wire as unknown as Wire, ids };
}

const decode = (wire: unknown, content: HostContent, revision: string) =>
  decodeIssuerProductionDeployArtifact(wire, content, revision);

const coldResults = new Map<string, Promise<{ artifact: VersionArtifact; imageId: string }>>();
/** The cold decode and image id of `accepted` with `assets`, once per distinct input. */
function cold(accepted: Uint8Array, assets: readonly AssetEntry[]) {
  const key = `${hashCanonicalId("b3:", accepted)} ${assets.map((entry) => `${entry.path}=${entry.contentId}`).join(" ")}`;
  let result = coldResults.get(key);
  if (result === undefined) {
    result = (async () => {
      const artifact = coldDeploy.decodeIssuerProductionDeployArtifact(
        lineOf(accepted, assets).wire,
        new coldDeploy.HostContent(),
        "cold",
      );
      return { artifact, imageId: await coldImage.releaseImageIdOfArtifact(artifact) };
    })();
    coldResults.set(key, result);
  }
  return result;
}

const fn = (name: string, value: string) =>
  `export async function ${name}() { "use server"; return ${value}; }`;
const file = (name: string, value: string) => ({ path: `app/${name}.ts`, source: fn(name, value) });

/**
 * A native-data closure with one module part per file of `files` (a server reference whose
 * version is the file's source), beside the parts of a query, its source and its read.
 */
function nativeIndex(files: readonly { readonly path: string; readonly source: string }[]) {
  return nativeSolidDataOperationsEntryBytesOf(
    admitNativeSolidDataOperationsArtifact({
      revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
      serverReferences: [
        {
          serverReferenceId: "ref",
          transport: "query",
          callableId: "load",
          declarationId: "load-decl",
          callableVersion: "load-v1",
          modulePath: "data.ts",
          exportName: "load",
        },
        ...files.map(({ path, source }) => ({
          serverReferenceId: `extra:${path}`,
          transport: "operation",
          callableId: `save:${path}`,
          declarationId: "save-decl",
          callableVersion: hashCanonicalId("b3:", Buffer.from(source)),
          modulePath: path,
          exportName: "save",
        })),
      ],
      queries: [
        {
          queryId: "query",
          queryVersion: "query-v1",
          declarationId: "query-decl",
          sourceServerReferenceId: "ref",
          routerKey: "query",
          modulePath: "query.ts",
          exportName: "query",
        },
      ],
      actions: [],
      router: {
        rootRouteId: "root",
        routes: [
          { routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: ["use"] },
        ],
      },
      routes: [{ routeId: "root", pathContract: "/" }],
      reads: [
        {
          queryUseSiteId: "use",
          ownerId: "App",
          occurrence: "read",
          queryId: "query",
          queryVersion: "query-v1",
          ownerRouteIds: ["root"],
          settlement: "route-preload",
          arguments: [],
        },
      ],
      activeView: [{ leafRouteId: "root", queryUseSiteId: "use" }],
      exports: [],
    }),
  );
}
/** The parts of every closure: the route rows, the query's module and its source's. */
const SHARED_PARTS = 3;

/** One project per edit shape; each is a whole accepted artifact with its native-data parts. */
const SHAPES = {
  base: {
    source: [fn("first", "1"), fn("second", "2")],
    files: [file("alpha", "1"), file("beta", "1")],
  },
  // One function body of one module changes.
  "one piece changes": {
    source: [fn("first", "1"), fn("second", "2")],
    files: [file("alpha", "2"), file("beta", "1")],
  },
  // A module is added and another removed.
  "adds and removes pieces": {
    source: [fn("first", "1"), fn("second", "2")],
    files: [file("alpha", "2"), file("gamma", "1")],
  },
  // The carrier's statements change places, and a module that sorts first moves the others.
  reorders: {
    source: [fn("second", "2"), fn("first", "1")],
    files: [file("aaa", "1"), file("alpha", "2"), file("gamma", "1")],
  },
} as const;
type Shape = keyof typeof SHAPES;

const accepted = new Map<Shape, Uint8Array>();
const SHELL = [asset("assets/shell.js", "export const shell = 1;\n")];

beforeAll(async () => {
  for (const [name, shape] of Object.entries(SHAPES) as [Shape, (typeof SHAPES)[Shape]][]) {
    const value = await nfArtifact({
      v: `v:${name}`,
      tenantId: "project-session",
      source: shape.source.join("\n"),
      additionalSources: shape.files,
      serverOperations: true,
    });
    accepted.set(
      name,
      encodeAcceptedServerArtifact({
        ...value,
        nativeSolidDataOperations: nativeIndex(shape.files),
      }),
    );
  }
  vi.resetModules();
  coldDeploy = await import("../src/production-deploy-artifact.js");
  coldImage = await import("../src/artifact-image.js");
}, 60_000);

/** Warm decode of `shape` under `key` against `base`; asserts it equals the cold decode. */
async function warmEqualsCold(
  host: HostContent,
  shape: Shape,
  key: string,
  base: ReadonlySet<string>,
  assets: readonly AssetEntry[] = SHELL,
) {
  const bytes = accepted.get(shape)!;
  const line = lineOf(bytes, assets, base);
  const warm = await counted(() => decode(line.wire, host, key));
  const expected = await cold(bytes, assets);
  expect(warm.value).toEqual(expected.artifact);
  const imageId = await releaseImageIdOfArtifact(warm.value);
  expect(imageId).toBe(expected.imageId);
  const count = (name: string) => warm.counts.get(name) ?? 0;
  return {
    artifact: warm.value,
    imageId,
    ids: line.ids,
    line,
    count,
    work: {
      decoded: count("server-host.artifact-codec-decode"),
      reused: count("server-host.artifact-codec-decode.reused"),
      servingReused: count("server-host.deploy-serving-artifact.reused"),
      partsParsed: count("program.native-data-module-part.rows-parsed"),
      partsReused: count("program.native-data-module-part.rows-reused"),
      newContent: count("server-host.deploy-piece-cache.miss"),
    },
  };
}

describe("deploy decode reuse (warm = cold)", () => {
  it("decodes each edit shape to the cold artifact and image id, parsing only changed parts", async () => {
    const host = new HostContent();
    const base = await warmEqualsCold(host, "base", "image:base", new Set());
    const parts = SHARED_PARTS + SHAPES.base.files.length;
    expect(base.work).toMatchObject({ decoded: 1, reused: 0, partsParsed: parts, partsReused: 0 });

    const one = await warmEqualsCold(host, "one piece changes", "preview:1", base.ids);
    expect(one.work).toMatchObject({
      decoded: 1,
      reused: 0,
      partsParsed: 1,
      partsReused: parts - 1,
    });
    expect(one.work.newContent).toBeLessThan(base.work.newContent);
    expect(one.imageId).not.toBe(base.imageId);

    const added = await warmEqualsCold(host, "adds and removes pieces", "preview:2", one.ids);
    expect(added.work).toMatchObject({ decoded: 1, partsParsed: 1, partsReused: parts - 1 });
    host.release("preview:1");

    const reordered = await warmEqualsCold(host, "reorders", "preview:3", added.ids);
    expect(reordered.work).toMatchObject({ decoded: 1, partsParsed: 1, partsReused: parts });
    host.release("preview:2");
    host.release("preview:3");
    host.release("image:base");
    expect(host.retainedCount).toBe(0);
  });

  it("hands a candidate of unchanged content the artifact already decoded", async () => {
    const host = new HostContent();
    const base = await warmEqualsCold(host, "base", "image:base", new Set());
    const preview = await warmEqualsCold(host, "one piece changes", "preview:1", base.ids);
    // The early candidate of the preview's content: no piece changed, nothing is decoded.
    const early = await warmEqualsCold(host, "one piece changes", "early:1", base.ids);
    expect(early.work).toMatchObject({ decoded: 0, reused: 1, servingReused: 1, partsParsed: 0 });
    expect(early.artifact).toBe(preview.artifact);
    const image = await counted(() => releaseImageIdOfArtifact(early.artifact));
    expect(image.counts.get("server-host.served-layout-serialize.bytes") ?? 0).toBe(0);
    expect(image.counts.get("server-host.entry-blake3") ?? 0).toBe(0);
    // The same accepted artifact with another serving asset (a save's line after its preview):
    // the accepted artifact is handed over, the serving artifact and its image are new.
    const assets = [...SHELL, asset("assets/extra.js", "export const extra = 1;\n")];
    const saved = await warmEqualsCold(host, "one piece changes", "early:2", base.ids, assets);
    expect(saved.work).toMatchObject({ decoded: 0, reused: 1, servingReused: 0 });
    expect(saved.artifact).not.toBe(preview.artifact);
    expect(saved.artifact.canonicalProject).toBe(preview.artifact.canonicalProject);
    expect(saved.imageId).not.toBe(preview.imageId);
    // Its successor, which names the content its early line held.
    const successor = await warmEqualsCold(
      host,
      "one piece changes",
      "image:next",
      new Set([...base.ids, ...saved.ids]),
      assets,
    );
    expect(successor.work).toMatchObject({ decoded: 0, reused: 1, servingReused: 1 });
    expect(successor.artifact).toBe(saved.artifact);
    // The live image again (an edit that changes no server content), after its other holders end.
    for (const key of ["preview:1", "early:1", "early:2", "image:base"]) host.release(key);
    const again = await warmEqualsCold(host, "one piece changes", "early:3", successor.ids, assets);
    expect(again.work).toMatchObject({ decoded: 0, reused: 1, servingReused: 1 });
    expect(again.artifact).toBe(saved.artifact);
  });

  it("decodes again after a discarded or superseded early candidate released its content", async () => {
    const host = new HostContent();
    const base = await warmEqualsCold(host, "base", "image:base", new Set());
    const held = host.retainedCount;
    const first = await warmEqualsCold(host, "one piece changes", "early:1", base.ids);
    // Discarded: the content only it named is dropped, although its artifact is still referenced.
    host.release("early:1");
    expect(host.retainedCount).toBe(held);
    // A line that relies on the dropped content refuses, as loudly as before.
    expect(() =>
      decode(lineOf(accepted.get("one piece changes")!, SHELL, first.ids).wire, host, "early:2"),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        message: expect.stringMatching(/b3:[0-9a-f]{32} is neither inline nor retained/u),
      }),
    );
    host.release("early:2");
    // The same candidate again, its content inline again: the store holds new arrays, so it decodes.
    const second = await warmEqualsCold(host, "one piece changes", "early:3", base.ids);
    expect(second.work).toMatchObject({ decoded: 1, reused: 0, servingReused: 0 });
    expect(second.work.newContent).toBe(first.work.newContent);
    expect(second.artifact).not.toBe(first.artifact);
    expect(second.artifact).toEqual(first.artifact);
    // Superseded by a newer early candidate, which shares content with it: releasing the
    // superseded line keeps what the newer one holds.
    const newer = await warmEqualsCold(host, "adds and removes pieces", "early:4", base.ids);
    host.release("early:3");
    const successor = await warmEqualsCold(
      host,
      "adds and removes pieces",
      "image:next",
      new Set([...base.ids, ...newer.ids]),
    );
    expect(successor.work).toMatchObject({ decoded: 0, reused: 1, servingReused: 1 });
    expect(successor.artifact).toBe(newer.artifact);
    // A line whose artifact names a piece the line omits refuses, held content or not.
    const omitted = structuredClone(successor.line.wire);
    omitted.pieces.pop();
    for (const [content, wire] of [
      [host, omitted],
      [
        new HostContent(),
        {
          ...lineOf(accepted.get("adds and removes pieces")!, SHELL).wire,
          pieces: lineOf(accepted.get("adds and removes pieces")!, SHELL).wire.pieces.slice(0, -1),
        },
      ],
    ] as const)
      expect(() => decode(wire, content, "early:5")).toThrowError(
        expect.objectContaining({
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          message: expect.stringMatching(/piece b3:[0-9a-f]{32} is not on the line/u),
        }),
      );
  });
});

// The decoder records what it decoded weakly: a hand-over must survive a collection while a
// preview, an early slot or an image holds the serving artifact, and must keep nothing alive
// that none of them holds.
describe("deploy decode reuse across a collection", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const collect = async () => {
    for (let round = 0; round < 3; round += 1) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  /** {@link warmEqualsCold} keeping only the work and ids, so no frame holds the artifact. */
  const decodedWork = async (...args: Parameters<typeof warmEqualsCold>) => {
    const { work, ids } = await warmEqualsCold(...args);
    return { work, ids };
  };

  it("hands a held candidate's artifact to an equal line after a collection", async () => {
    const host = new HostContent();
    const base = await decodedWork(host, "base", "image:base", new Set());
    const preview = await warmEqualsCold(host, "one piece changes", "preview:1", base.ids);
    await collect();
    const early = await warmEqualsCold(host, "one piece changes", "early:1", base.ids);
    expect(early.work).toMatchObject({ decoded: 0, reused: 1, servingReused: 1 });
    expect(early.artifact).toBe(preview.artifact);
  });

  it("decodes again once nothing holds the artifact, its content still held", async () => {
    const host = new HostContent();
    const base = await decodedWork(host, "base", "image:base", new Set());
    const preview = await decodedWork(host, "one piece changes", "preview:1", base.ids);
    expect(preview.work).toMatchObject({ decoded: 1, reused: 0 });
    await collect();
    const early = await decodedWork(host, "one piece changes", "early:1", base.ids);
    expect(early.work).toMatchObject({ decoded: 1, reused: 0, servingReused: 0 });
  });
});
