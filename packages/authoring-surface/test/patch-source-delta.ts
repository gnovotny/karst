import { sourceContentHash } from "@karst/nf-transform/project-correspondence";

import {
  compareCanonicalPath,
  parsePatchEnvelopeV1,
  prepareParsedPatchSourceChangeV1,
} from "../src/patch-envelope-v1";

const ENCODER = new TextEncoder();

/**
 * Drives the live preparer over a whole source population and adds the text each path ends with.
 * Ingress reads only the addressed paths, so this complete-population form lives with the tests.
 */
export async function preparePatchSourceDeltaV1(
  patch: string,
  acceptedSource: readonly { readonly path: string; readonly source: string }[],
  matchInputs: Parameters<typeof prepareParsedPatchSourceChangeV1>[2],
) {
  const parsed = parsePatchEnvelopeV1(patch);
  if (!parsed.ok) return parsed;
  const requested = new Set(parsed.value.paths);
  const selected = await Promise.all(
    acceptedSource
      .filter((file) => requested.has(file.path))
      .map(async (file) =>
        Object.freeze({
          ...file,
          contentHash: await sourceContentHash(ENCODER.encode(file.source)),
        }),
      ),
  );
  const prepared = await prepareParsedPatchSourceChangeV1(parsed.value, selected, matchInputs);
  if (!prepared.ok) return prepared;
  const prospective = new Map(acceptedSource.map((file) => [file.path, file.source]));
  if (prepared.value.kind === "prepared") {
    for (const operation of prepared.value.delta.operations) {
      if (operation.operation === "delete") prospective.delete(operation.path);
      else prospective.set(operation.path, operation.targetSource);
    }
  }
  return {
    ok: true as const,
    value: {
      ...prepared.value,
      prospectiveSource: [...prospective.entries()]
        .sort(([left], [right]) => compareCanonicalPath(left, right))
        .map(([path, source]) => Object.freeze({ path, source })),
    },
  };
}
