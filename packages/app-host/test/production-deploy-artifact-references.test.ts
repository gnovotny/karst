import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsPiecesV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
} from "@karst/atlas";
import {
  acceptedServerArtifactPieceSource,
  acceptedServerArtifactPiecesOf,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
} from "../src/accepted-artifact-codec.js";
import { admitPreviewArtifact, type AssetEntry, type VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import {
  HostContent,
  decodeProductionDeployArtifact,
  decodeIssuerProductionDeployArtifact,
  decodeSignedProductionDeployArtifact,
  encodeProductionDeployArtifactReferences,
} from "../src/production-deploy-artifact.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { nfArtifact } from "./fixtures/nf.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { uiPieceArtifact } from "./fixtures/ui-artifact.js";

/** Counts of the work counters `run` reports. */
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

function asset(path: string, contentType: AssetEntry["contentType"], text: string): AssetEntry {
  return Object.freeze({
    path,
    contentType,
    bytesBase64: Buffer.from(text).toString("base64"),
    contentId: hashCanonicalId("b3:", Buffer.from(text)),
  });
}

interface Wire {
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

const MODULE_PATH = `m/b3-${"a".repeat(32)}.js`;
const moduleText = "export const library = true;\n";
const artifact: VersionArtifact = Object.freeze({
  tenantId: "project-session",
  v: "v:references",
  emitterAbi: "karst-project-source-only/1",
  routes: [],
  residue: [],
  nfProto: new TextEncoder().encode("v:references"),
  assets: Object.freeze([
    asset("index.html", "text/html", "<!doctype html>"),
    asset(MODULE_PATH, "text/javascript", moduleText),
  ]),
});

function referenced(base?: ReadonlySet<string>) {
  const { assets, ...accepted } = artifact;
  return lineOf(encodeAcceptedServerArtifact(accepted as VersionArtifact), assets!, base);
}

const candidateFailed = (message: RegExp) => ({
  code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
  fault: "system",
  message: expect.stringMatching(message),
  repair: expect.objectContaining({
    id: "report-system-fault",
    params: expect.objectContaining({ phase: "transition", reason: "candidate-failed" }),
  }),
});

describe("production deploy artifact host content", () => {
  it("carries every id outside the base inline, once per line, and refers to the rest", async () => {
    const twin = asset("copy.js", "text/javascript", moduleText);
    const { assets, ...accepted } = artifact;
    const encoded = encodeAcceptedServerArtifact(accepted as VersionArtifact);
    const first = lineOf(encoded, [...assets!, twin]);
    // A content id already inline earlier on the same line is named only.
    expect(first.wire.assets.map((entry) => "bytesBase64" in entry)).toEqual([true, true, false]);
    expect(first.wire.pieces.every((entry) => "bytesBase64" in entry)).toBe(true);
    expect(first.ids.size).toBe(first.wire.pieces.length + 2);
    const content = new HostContent();
    const received = await counted(() => decode(first.wire, content, "r1"));
    expect(received.value.assets!.map((entry) => entry.path)).toEqual([
      "index.html",
      MODULE_PATH,
      "copy.js",
    ]);
    expect(received.counts.get("server-host.inline-content.ids")).toBe(first.ids.size);
    expect(received.counts.get("server-host.retained-content.ids")).toBe(1);

    // Against the base it holds, nothing is inline and nothing is verified again.
    const next = lineOf(encoded, [...assets!, twin], first.ids);
    expect([...next.wire.pieces, ...next.wire.assets].some((entry) => "bytesBase64" in entry)).toBe(
      false,
    );
    const warm = await counted(() => decode(next.wire, content, "r2"));
    expect(warm.value).toEqual(received.value);
    expect(warm.counts.get("server-host.inline-content.ids") ?? 0).toBe(0);
    expect(warm.counts.get("server-host.artifact-piece-verify") ?? 0).toBe(0);
    expect(warm.counts.get("server-host.deploy-piece-cache.hit")).toBe(next.wire.pieces.length + 3);
    // A host lacking those ids refuses the line instead of serving other bytes.
    expect(() => decode(next.wire, new HostContent(), "r1")).toThrowError(
      expect.objectContaining(candidateFailed(/b3:[0-9a-f]{32} is neither inline nor retained/u)),
    );
    content.release("r1");
    content.release("r2");
    expect(content.retainedCount).toBe(0);
  });

  it("admits and decodes only changed UI pieces while live revisions retain their bodies", async () => {
    const content = new HostContent();
    const before = lineOf(encodeAcceptedServerArtifact(uiPieceArtifact("ui-before")), []);
    const afterBytes = encodeAcceptedServerArtifact(uiPieceArtifact("ui-after"));
    const after = lineOf(afterBytes, [], before.ids);
    const first = await counted(() => decode(before.wire, content, "r1"));
    expect(first.counts.get("program.ui-artifact.piece-encoded")).toBeGreaterThan(1);
    const next = await counted(() => decode(after.wire, content, "r2"));
    expect(next.counts.get("program.ui-artifact.piece-encoded")).toBe(1);
    expect(next.counts.get("program.ui-artifact.piece-decoded")).toBe(1);
    // Only the ids `before` lacks travel inline.
    expect(next.counts.get("server-host.inline-content.ids")).toBe(
      [...after.ids].filter((id) => !before.ids.has(id)).length,
    );
    expect(next.value.v).toBe("ui-after");
    content.release("r1");
    const again = await counted(() =>
      decode(lineOf(afterBytes, [], after.ids).wire, content, "r3"),
    );
    expect(again.counts.get("program.ui-artifact.piece-encoded") ?? 0).toBe(0);
    expect(again.counts.get("program.ui-artifact.piece-decoded") ?? 0).toBe(0);
    content.release("r2");
    content.release("r3");
    expect(content.retainedCount).toBe(0);
    // A released id must come inline again.
    expect(() => decode(lineOf(afterBytes, [], after.ids).wire, content, "r4")).toThrow(
      /neither inline nor retained/u,
    );
    content.release("r4");
    const reopened = await counted(() => decode(lineOf(afterBytes, []).wire, content, "r4"));
    expect(reopened.counts.get("program.ui-artifact.piece-encoded")).toBeGreaterThan(1);
    content.release("r4");
  });

  it("trusts the channel envelope while still verifying a file envelope", async () => {
    const { wire } = referenced();
    const content = new HostContent();
    const inline = await counted(() => decode(wire, content, "r1"));
    expect(inline.value).toEqual(artifact);
    expect(inline.counts.get("server-host.deploy-envelope-hash.bytes") ?? 0).toBe(0);
    // Inline bytes are verified against their id once, on intake.
    expect(inline.counts.get("server-host.artifact-piece-verify")).toBe(
      wire.pieces.length + wire.assets.length,
    );
    const bytes = Buffer.from(JSON.stringify(wire));
    const digest = hashCanonicalId("b3:", bytes);
    const file = await counted(() =>
      decodeSignedProductionDeployArtifact(bytes, digest, content, "r2"),
    );
    expect(file.value).toEqual(inline.value);
    expect(file.counts.get("server-host.deploy-envelope-hash.bytes")).toBe(bytes.length);
    expect(file.counts.get("server-host.artifact-piece-verify") ?? 0).toBe(0);
    expect(() =>
      decodeSignedProductionDeployArtifact(
        Buffer.from(`${JSON.stringify(wire)} `),
        digest,
        content,
        "r3",
      ),
    ).toThrow("deploy artifact digest mismatch");
  });

  it("resolves inline and retained assets to the same image and entries", async () => {
    const first = referenced();
    expect(first.wire.assets[1]).toEqual({
      path: MODULE_PATH,
      contentType: "text/javascript",
      id: hashCanonicalId("b3:", Buffer.from(moduleText)),
      bytesBase64: Buffer.from(moduleText).toString("base64"),
    });
    const content = new HostContent();
    const decoded = decode(first.wire, content, "r1");
    expect(decoded).toEqual(artifact);
    const image = await counted(() => releaseImageIdOfArtifact(decoded));
    // Intake verified each asset against its id: the image reuses both ids and hashes neither.
    expect(image.counts.get("server-host.asset-blake3") ?? 0).toBe(0);
    expect(image.value).toBe(await releaseImageIdOfArtifact(artifact));
    // Unchanged content keeps its verified entry across activations.
    const again = decode(referenced(first.ids).wire, content, "r2");
    expect(again.assets![1]).toBe(decoded.assets![1]);
    expect(() => decodeProductionDeployArtifact(first.wire)).toThrow(/needs its host content/u);
  });

  it("holds each accepted artifact piece once while a revision holds it", async () => {
    const value = await nfArtifact({
      v: "v:pieces",
      tenantId: "project-session",
      source: `export function hello() { "use server"; return 1; }`,
    });
    const accepted = encodeAcceptedServerArtifact(value);
    const pieces = acceptedServerArtifactPiecesOf(accepted);
    expect(pieces.length).toBeGreaterThan(0);
    const content = new HostContent();
    const { wire, ids } = lineOf(accepted, []);
    // A line that names a piece without its bytes, to a host lacking it, refuses the activation.
    expect(() => decode(lineOf(accepted, [], ids).wire, content, "r0")).toThrowError(
      expect.objectContaining(candidateFailed(/piece|content/u)),
    );
    content.release("r0");

    const first = await counted(() => decode(wire, content, "r1"));
    expect(first.value.canonicalProject).toEqual(value.canonicalProject);
    const pieceBytes = pieces.reduce((sum, piece) => sum + piece.bytes.byteLength, 0);
    expect(first.counts.get("server-host.inline-content.bytes")).toBe(pieceBytes);
    expect(first.counts.get("server-host.artifact-piece-verify.bytes")).toBe(pieceBytes);
    expect(first.counts.get("server-host.admit-preview-artifact") ?? 0).toBe(0);
    // The host's read of the same accepted bytes as its predecessor reuses this decode while the
    // serving artifact lives; the predecessor's own piece copies are verified, not decoded.
    const prior = await counted(async () =>
      decodeAcceptedServerArtifact(
        Uint8Array.from(accepted),
        acceptedServerArtifactPieceSource(
          pieces.map((piece) => ({ id: piece.id, bytes: piece.bytes.slice() })),
        ),
      ),
    );
    expect(prior.counts.get("server-host.artifact-codec-decode") ?? 0).toBe(0);
    expect(prior.counts.get("server-host.artifact-piece-verify.bytes")).toBe(pieceBytes);
    expect(prior.value.canonicalProject).toBe(first.value.canonicalProject);
    // A successor naming the same pieces, inline or retained, hashes and parses none of them again.
    const second = await counted(() => decode(wire, content, "r2"));
    expect(second.counts.get("server-host.artifact-piece-verify.bytes") ?? 0).toBe(0);
    expect(second.counts.get("server-host.deploy-piece-cache.hit")).toBe(pieces.length);
    content.release("r1");
    expect(content.retainedCount).toBe(pieces.length);
    content.release("r2");
    expect(content.retainedCount).toBe(0);
  });

  it("decodes a native index and its module parts as plain bytes that serving admits", async () => {
    const LONG_PATH = `/${"a".repeat(200)}`;
    const operations = nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact({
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
            { routeId: "root", pathContract: LONG_PATH, children: [], preloadQueryUseSiteIds: [] },
          ],
        },
        routes: [{ routeId: "root", pathContract: LONG_PATH }],
      }),
    );
    expect(nativeSolidDataOperationsPiecesV1(operations)).toHaveLength(1);
    const value: VersionArtifact = {
      v: "v:blob-piece",
      tenantId: "project-session",
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      nfProto: new Uint8Array([1, 2, 3]),
      nativeSolidDataOperations: operations,
    };
    const accepted = encodeAcceptedServerArtifact(value);
    const [piece] = acceptedServerArtifactPiecesOf(accepted);
    expect(piece!.bytes).toBe(operations);
    const pieceBytes = acceptedServerArtifactPiecesOf(accepted).reduce(
      (sum, item) => sum + item.bytes.length,
      0,
    );
    const { wire, ids } = lineOf(accepted, []);

    // Inline bytes decode from a Buffer; the field is a plain view of the verified bytes.
    const content = new HostContent();
    const read = await counted(() => decode(wire, content, "r1"));
    const field = read.value.nativeSolidDataOperations!;
    expect(read.counts.get("server-host.artifact-piece-verify.bytes")).toBe(pieceBytes);
    expect(Object.getPrototypeOf(field)).toBe(Uint8Array.prototype);
    expect(field).toEqual(operations);
    const image = await counted(() => releaseImageIdOfArtifact(read.value));
    // The fresh native index layout copy takes the verified piece's digest. Only routes.json
    // is hashed; neither the index nor its module part needs another full-file hash.
    expect(image.counts.get("server-host.entry-blake3")).toBe(1);
    expect(image.counts.get("server-host.artifact-blob-hash.bytes") ?? 0).toBe(0);
    expect(image.value).toBe(await releaseImageIdOfArtifact({ ...value, assets: [] }));
    const warm = await counted(() => decode(lineOf(accepted, [], ids).wire, content, "r2"));
    expect(warm.counts.get("program.native-data-module-part.external-hashed.bytes") ?? 0).toBe(0);
    expect(warm.counts.get("program.native-data-module-part.encoded.bytes") ?? 0).toBe(0);
    expect(warm.counts.get("server-host.inline-content.bytes") ?? 0).toBe(0);
    expect(warm.value.nativeSolidDataOperations).toEqual(field);
    content.release("r1");
    content.release("r2");
    expect(content.retainedCount).toBe(0);
    const reopened = await counted(() => decode(wire, content, "r3"));
    expect(
      reopened.counts.get("program.native-data-module-part.external-hashed.bytes"),
    ).toBeGreaterThan(0);
    content.release("r3");

    // The deploy decode always carries the serving asset list, here empty.
    const authority = { releaseImageId: await releaseImageIdOfArtifact({ ...value, assets: [] }) };
    const selected = await admitSelectedArtifactForServing({ artifact: read.value, authority });
    expect(selected.artifact.nativeSolidDataOperations).toEqual(operations);
    // The Buffer itself is refused, which is why the decode exposes a plain view.
    await expect(
      admitSelectedArtifactForServing({
        artifact: { ...read.value, nativeSolidDataOperations: Buffer.from(operations) },
        authority,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
        }),
      ],
    });

    // Other inline bytes under the piece's id refuse the activation.
    const changed = structuredClone(wire);
    changed.pieces[0] = {
      id: piece!.id,
      bytesBase64: Buffer.from(Uint8Array.from(operations).reverse()).toString("base64"),
    };
    expect(() => decode(changed, new HostContent(), "r1")).toThrowError(
      expect.objectContaining(candidateFailed(/content b3:[0-9a-f]{32} differs from its bytes/u)),
    );
  });

  it("resolves a piece from content first held as an asset", async () => {
    const operations = nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact({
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
            { routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] },
          ],
        },
        routes: [{ routeId: "root", pathContract: "/" }],
      }),
    );
    const id = hashCanonicalId("b3:", operations);
    const file: AssetEntry = Object.freeze({
      path: "data.png",
      contentType: "image/png" as const,
      bytesBase64: Buffer.from(operations).toString("base64"),
      contentId: id,
    });
    const base: VersionArtifact = {
      v: "v:as-asset",
      tenantId: "project-session",
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      nfProto: new Uint8Array([1]),
    };
    const content = new HostContent();
    const first = lineOf(encodeAcceptedServerArtifact(base), [file]);
    decode(first.wire, content, "r1");
    const accepted = encodeAcceptedServerArtifact({
      ...base,
      v: "v:as-piece",
      nativeSolidDataOperations: operations,
    });
    const next = lineOf(accepted, [], first.ids);
    expect(next.wire.pieces).toContainEqual({ id });
    const decoded = decode(next.wire, content, "r2");
    expect(decoded.nativeSolidDataOperations).toEqual(operations);
  });

  it.each([true, false])(
    "keeps a reverting successor's holds when its image's draining generation retires during its admission (marked admitting: %s)",
    (marked) => {
      const lineOfImage = (value: VersionArtifact, base?: ReadonlySet<string>) => {
        const { assets, ...accepted } = value;
        return lineOf(encodeAcceptedServerArtifact(accepted as VersionArtifact), assets!, base);
      };
      const other: VersionArtifact = Object.freeze({
        ...artifact,
        v: "v:other",
        nfProto: new TextEncoder().encode("v:other"),
        assets: Object.freeze([
          asset("index.html", "text/html", "<!doctype html><p>other"),
          asset(MODULE_PATH, "text/javascript", moduleText),
        ]),
      });
      const content = new HostContent();
      // S1 activates, then S2; S1 drains.
      const s1 = lineOfImage(artifact);
      decode(s1.wire, content, "S1");
      const s2 = lineOfImage(other, s1.ids);
      decode(s2.wire, content, "S2");
      // S3 reverts to S1's image: its line relies on S2's ids and takes the rest under key S1.
      const s3 = lineOfImage(artifact, s2.ids);
      if (marked) content.admitting = "S1";
      decode(s3.wire, content, "S1");
      // S1's last pin drops while S3 is being admitted.
      content.retire("S1");
      content.admitting = undefined;
      // S3 is current; S2 drains out.
      content.retire("S2");
      // S4 relies on S3's ids.
      const s4 = () => decode(lineOfImage(artifact, s3.ids).wire, content, "S4");
      if (marked) expect(s4()).toEqual(artifact);
      else expect(s4).toThrow(/neither inline nor retained/u);
    },
  );

  it("refuses inline content that differs from its id as KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN candidate-failed", () => {
    const { wire } = referenced();
    wire.assets[1] = {
      ...wire.assets[1],
      bytesBase64: Buffer.from("export const library = false;\n").toString("base64"),
    };
    expect(() => decode(wire, new HostContent(), "r1")).toThrowError(
      expect.objectContaining(candidateFailed(/content b3:[0-9a-f]{32} differs from its bytes/u)),
    );
  });

  it("names the admission refusal that fails a decoded deploy artifact", () => {
    const { wire } = referenced();
    wire.assets[0] = { ...wire.assets[0], contentType: "text/plain" };
    expect(() => decode(wire, new HostContent(), "r1")).toThrow(
      /^production deploy artifact failed admission: KST_[A-Z0-9_]+ \S/u,
    );
  });

  it("keeps refusing a frozen asset whose contentId does not match its bytes", () => {
    const wrong = Object.freeze({
      ...asset("index.html", "text/html", "a"),
      contentId: `b3:${"0".repeat(32)}` as `b3:${string}`,
    });
    const candidate = { ...artifact, assets: [wrong] };
    expect(
      admitPreviewArtifact(candidate).map(
        (failure) =>
          (failure as { repair?: { params?: { reason?: string } } }).repair?.params?.reason,
      ),
    ).toContain("content-id-mismatch");
    expect(
      admitPreviewArtifact(candidate).map(
        (failure) =>
          (failure as { repair?: { params?: { reason?: string } } }).repair?.params?.reason,
      ),
    ).toContain("content-id-mismatch");
  });
});
