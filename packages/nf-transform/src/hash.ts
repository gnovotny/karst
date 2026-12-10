import { hashCanonicalId, idToDigest, uvarint } from "@karst/crypto";
import type { NormNode } from "@karst/nf-core";
import { assignContentIds } from "@karst/nf-core";
import type { ProtoNode } from "./proto";

/**
 * blake3-merkle id assignment over the normal form (blake3 (wasm)
 * merkle over the normalized AST). Payload bytes are owned by @karst/nf-core;
 * this module only applies the hash.
 *
 * Project identity reuses the same BLAKE3 instance
 * with a distinct domain tag and `prj_` prefix — never `b3:`.
 */

/** Domain tag for project roots — distinct from ir `nf-v6` / `b3:`. */
const PROJECT_DOMAIN = "project-v1";
const PROJECT_ID_PREFIX = "prj_";
const utf8 = new TextEncoder();

export async function assignIds(root: ProtoNode): Promise<NormNode> {
  return assignIdsSync(root);
}

/**
 * The canonical NF merkle walk, synchronous. The walk itself is @karst/nf-core's one
 * canonical implementation (ir owns payload AND walk), hashing with `@karst/crypto`'s
 * canonical BLAKE3.
 */
export function assignIdsSync(root: ProtoNode): NormNode {
  return assignContentIds(root);
}

/**
 * Unambiguous domain-separated payload over ordered `(path, nf.id)` pairs
 * Callers must supply canonical path order.
 *
 * ```
 * utf8(project-v1) 0x00
 * uvarint(#pairs)
 * { uvarint(byteLen(path)) utf8(path) canonical digest bytes }*
 * ```
 *
 * Length-prefixed paths + fixed canonical digests keep the encoding injective;
 * the domain tag + `prj_` prefix keep project ids out of the `b3:` node space.
 */
function projectIdPayload(pairs: ReadonlyArray<readonly [path: string, nfId: string]>): Uint8Array {
  const parts: Uint8Array[] = [
    utf8.encode(PROJECT_DOMAIN),
    Uint8Array.of(0),
    uvarint(pairs.length),
  ];
  for (const [path, nfId] of pairs) {
    const pathBytes = utf8.encode(path);
    parts.push(uvarint(pathBytes.length), pathBytes, idToDigest(nfId));
  }
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Project root id: `prj_` + blake3-hex over {@link projectIdPayload}.
 * Same hasher stack as node ids; different domain and prefix.
 */
export async function hashProjectId(
  pairs: ReadonlyArray<readonly [path: string, nfId: string]>,
): Promise<string> {
  const payload = projectIdPayload(pairs);
  return hashCanonicalId(PROJECT_ID_PREFIX, payload);
}
