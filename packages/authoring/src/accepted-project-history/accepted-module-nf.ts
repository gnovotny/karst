/** The NF modules of one accepted revision, read from the normal form history retained for it. */
import type { NormNode } from "@karst/nf-core";
import { decodeRetainedNfModule } from "@karst/nf-core/retained-module";

import type { NormalizedProjectPublicationV2 } from "./history.js";

/** The module paths of one accepted revision's retained normal form, each with its NF id. */
export function acceptedModuleIdsV1(
  normalized: Pick<NormalizedProjectPublicationV2, "nodes">,
): ReadonlyMap<string, string> {
  return new Map(
    normalized.nodes.flatMap((node) =>
      node.kind === "leaf" && node.value.kind === "module"
        ? [[node.value.path, node.value.nfId] as const]
        : [],
    ),
  );
}

/**
 * The NF module of one accepted revision at an exact path, decoded from its retained normal form
 * on first read; undefined for a path the revision has no module at.
 */
export function acceptedModuleNfV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
): (path: string) => NormNode | undefined {
  const ids = acceptedModuleIdsV1(normalized);
  const material = new Map(
    normalized.material
      .filter((row) => row.kind === "module")
      .map((row) => [row.id as string, row] as const),
  );
  const decoded = new Map<string, NormNode>();
  return (path) => {
    const known = decoded.get(path);
    if (known !== undefined) return known;
    const nfId = ids.get(path);
    if (nfId === undefined) return undefined;
    const row = material.get(nfId);
    if (row === undefined)
      throw new TypeError(`accepted normal form omits ${JSON.stringify(path)}`);
    const nf = decodeRetainedNfModule(row.bytes, nfId);
    decoded.set(path, nf);
    return nf;
  };
}
