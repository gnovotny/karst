/**
 * Build a deterministic, pre-encoded fixture for the SQLite/LMDB storage
 * comparison. Generation is intentionally outside benchmark timing.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

import {
  createAcceptedHistoryObject,
  encodeAcceptedHistoryObject,
  type AcceptedHistoryObjectKindV1,
} from "../src/accepted-project-history/objects.js";

type FixtureObject = {
  readonly role: "source" | "artifact" | "large-artifact" | "storage-payload";
  readonly variant?: number;
  readonly id: `aho1_b3:${string}`;
  readonly bytes: string;
  readonly encodedSha256: string;
};

type AcceptedObjectInput = {
  readonly kind: AcceptedHistoryObjectKindV1;
  readonly roots: readonly string[];
  readonly bytes: Uint8Array;
};

const encoder = new TextEncoder();
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const acceptedObject = (
  input: AcceptedObjectInput,
): { readonly id: `aho1_b3:${string}`; readonly encoded: Uint8Array } => {
  const encoded = encodeAcceptedHistoryObject(input);
  return { id: createAcceptedHistoryObject(input).objectId, encoded };
};

const fixtureObject = (
  role: FixtureObject["role"],
  input: AcceptedObjectInput,
  variant?: number,
): FixtureObject => {
  const object = acceptedObject(input);
  return {
    role,
    ...(variant === undefined ? {} : { variant }),
    id: object.id,
    bytes: Buffer.from(object.encoded).toString("base64"),
    encodedSha256: sha256(object.encoded),
  };
};

const sourceBytes = (index: number, variant: number | undefined): Uint8Array => {
  const suffix = variant === undefined ? "initial" : `edit-${variant}`;
  const lines = [
    `// karst storage fixture: ${suffix} source ${index}`,
    `export const fixtureIndex = ${index};`,
    `export const fixtureVariant = ${variant ?? 0};`,
    "export function fixtureValue(input: number): number {",
    "  return input + fixtureIndex + fixtureVariant;",
    "}",
  ];
  for (let line = 0; line < 42; line += 1) {
    lines.push(`export const value${line} = fixtureValue(${line});`);
  }
  return encoder.encode(`${lines.join("\n")}\n`);
};

const syntheticArtifactBytes = (variant: number, size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  const seed = (variant * 37 + size) % 256;
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (seed + index * 17 + Math.floor(index / 251)) % 256;
  }
  return bytes;
};

const metadataBytes = (index: number): Uint8Array => {
  const prefix = encoder.encode(
    JSON.stringify({
      kind: "storage-payload",
      fixture: "karst-storage-engine-v1",
      index,
      note: "synthetic metadata payload; not a semantic claim node",
    }),
  );
  const bytes = new Uint8Array(1024);
  bytes.set(prefix);
  for (let offset = prefix.length; offset < bytes.length; offset += 1) {
    bytes[offset] = (index * 29 + offset * 7) % 256;
  }
  return bytes;
};

const initialObjects: FixtureObject[] = [];
for (let index = 0; index < 512; index += 1) {
  initialObjects.push(
    fixtureObject("source", {
      kind: "source",
      roots: [],
      bytes: sourceBytes(index, undefined),
    }),
  );
}

const editObjects: FixtureObject[] = [];
for (let variant = 0; variant < 64; variant += 1) {
  editObjects.push(
    fixtureObject(
      "source",
      { kind: "source", roots: [], bytes: sourceBytes(variant, variant) },
      variant,
    ),
    fixtureObject(
      "artifact",
      {
        kind: "artifact",
        roots: [],
        bytes: syntheticArtifactBytes(variant, 8 * 1024),
      },
      variant,
    ),
    fixtureObject(
      "large-artifact",
      {
        kind: "artifact",
        roots: [],
        bytes: syntheticArtifactBytes(variant, 128 * 1024),
      },
      variant,
    ),
  );
}

const output = process.argv[2];
if (output === undefined || output.length === 0) {
  throw new Error("usage: node --import tsx storage-engine-fixture.ts OUTPUT.json");
}

const fixture = {
  provenance: {
    schema: "karst.storage-engine-fixture.v1",
    generator: "packages/authoring/bench/storage-engine-fixture.ts",
    canonicalEnvelope: "@karst/authoring encodeAcceptedHistoryObject v1",
    id: "@karst/authoring createAcceptedHistoryObject",
    source: {
      kind: "generated representative TypeScript modules",
      rawByteRange: "1-4KiB target; deterministic template with 42 value exports",
      initialCount: 512,
      editVariantCount: 64,
    },
    artifacts: {
      kind: "synthetic deterministic bytes wrapped in the real accepted-history artifact envelope",
      sizes: { artifact: 8 * 1024, "large-artifact": 128 * 1024 },
    },
    metadata: {
      countPerEdit: 4,
      payloadBytes: 1024,
      envelopeKind: "source",
      role: "storage-payload",
      semanticClaimNodes: false,
    },
    timingBoundary: "all canonical encoding and hashing occurs before benchmark timing",
  },
  objects: initialObjects,
  edits: Array.from({ length: 64 }, (_, variant) => [
    ...editObjects.filter((object) => object.variant === variant),
    ...Array.from({ length: 4 }, (_, index) =>
      fixtureObject(
        "storage-payload",
        { kind: "source", roots: [], bytes: metadataBytes(variant * 4 + index) },
        variant,
      ),
    ),
  ]),
};

writeFileSync(output, `${JSON.stringify(fixture)}\n`);
