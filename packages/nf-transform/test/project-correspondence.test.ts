import { hashCanonicalId, uvarint } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { sourceContentHash } from "../src/project-correspondence";

const ENCODER = new TextEncoder();

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function lengthPrefixedBytes(bytes: Uint8Array): Uint8Array {
  return concatBytes([uvarint(bytes.length), bytes]);
}

function lengthPrefixed(value: string): Uint8Array {
  return lengthPrefixedBytes(ENCODER.encode(value));
}

describe("saved source ids", () => {
  test("binds the exact source domain before raw bytes", async () => {
    const bytes = Uint8Array.from([0, 128, 255]);
    const expected = hashCanonicalId(
      "b3:",
      concatBytes([lengthPrefixed("saved-source-v1"), bytes]),
    );

    expect(await sourceContentHash(bytes)).toBe(expected);
    expect(await sourceContentHash(bytes)).not.toBe(hashCanonicalId("b3:", bytes));
  });

  test("changes for BOM, newline, comment, side-effect, reorder, and empty-byte mutations", async () => {
    const variants = [
      new Uint8Array(),
      ENCODER.encode(
        '\uFEFF// comment\r\nimport "./side-effect";\r\nexport const answer = 42;\r\n',
      ),
      ENCODER.encode('// comment\nimport "./side-effect";\nexport const answer = 42;\n'),
      ENCODER.encode('// changed\nimport "./side-effect";\nexport const answer = 42;\n'),
      ENCODER.encode('import "./other-effect";\nexport const answer = 42;\n'),
      ENCODER.encode("export const second = 2;\nexport const first = 1;\n"),
      ENCODER.encode("export const first = 1;\nexport const second = 2;\n"),
    ];
    const ids = await Promise.all(variants.map((value) => sourceContentHash(value)));

    expect(new Set(ids).size).toBe(variants.length);
    expect(await sourceContentHash(variants[1]!)).toBe(
      await sourceContentHash(new Uint8Array(variants[1]!)),
    );
  });
});
