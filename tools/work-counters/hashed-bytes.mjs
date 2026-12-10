/**
 * Bytes hashed per edit. `hashedBytes(counters)` sums the work counters whose
 * value is the number of bytes fed to a content hash. The set is an explicit allowlist of exact
 * counter names (every `workCount("....bytes", n)` in `packages/*\/src` was classified), so a new
 * `.bytes` counter is never counted until it is added here.
 *
 * Counted (bytes hashed, each hash site once):
 *   server-host.entry-blake3.bytes                       image-manifest entry digests (blake3)
 *   server-host.server-module-partition-digest.bytes     server module partition digest input
 *   server-host.server-execution-manifest-hash.bytes     execution manifest JSON
 *   server-host.artifact-blob-hash.bytes                 accepted server blob piece identity
 *   server-host.artifact-piece-encode.bytes              accepted server JSON piece identity
 *   server-host.artifact-piece-verify.bytes              received piece digest verification
 *   server-host.asset-content-id.bytes                   served asset content id check (b3)
 *   server-host.deploy-envelope-hash.bytes               deploy envelope digest (b3, server host)
 *   server-host.nf-worker-boot.entry-hash.bytes   NF worker boot entry hash
 *   project-service.deploy-envelope-hash.bytes           deploy envelope digest (b3, project service)
 *   project-service.published-file-hash.bytes            published text file content id (b3)
 *   service.server-claim-owner-hash.bytes                 server claim owner artifact hash
 *   service.transition-source-id.bytes                    transition source id (b3)
 *   service.interpreter-source-id.bytes                   interpreter source id (b3)
 *   program.native-data-module-part.hashed.bytes         native owner part identity
 *   program.native-data-module-part.external-hashed.bytes received native part verification
 *   program.native-data-index.hashed.bytes               native index authority
 *   program.ui-artifact-hash.bytes                       UI artifact carrier id
 *   program.ui-artifact.piece-bytes                      UI piece identity at ownership
 *   service.analysis-snapshot.parts.bytes                 immutable analysis page identity
 *   program.linked-nf-program-id.bytes                   NF record id
 *   browser.native-data-hash.decode.bytes                UI island native data digest check
 *
 * Deliberately not counted:
 *   server-host.server-module-hash.bytes, server-host.routes-json-hash.bytes
 *       subsets of server-host.entry-blake3.bytes (same bytes, same hash): counting them double counts.
 *   copy / decode / encode / scan / serialize / IO, not hashing:
 *     server-host.artifact-codec-{decode,encode}, artifact-bytes-compare,
 *     deploy-nested-artifact-base64-decode, asset-base64-decode, served-layout-asset-decode,
 *     served-layout-nf-proto-copy, routes-json-serialize, perimeter-asset-scan, native-data-decode;
 *     project-service.{release-event,published-file-served,publication-write,own-delivery-artifact,
 *     preview,program-server-envelope,program-client-envelope,delivery-artifact-copy,
 *     delivery-artifact-read-copy,deploy-envelope-base64-decode};
 *     program.{ui-artifact-decode,encode-revision-manifest,decode-revision-manifest};
 *     nf-schema.{encode,decode}-nf-record; service.{ui-artifact-encode,server-claim-owner-encode};
 *     client-runtime.material-key (JSON key length), client-executor.* (compile inputs),
 *     browser.decode-project-revision.
 */
const HASHED_BYTE_COUNTERS = new Set([
  "server-host.entry-blake3.bytes",
  "server-host.server-module-partition-digest.bytes",
  "server-host.server-execution-manifest-hash.bytes",
  "server-host.artifact-blob-hash.bytes",
  "server-host.artifact-piece-encode.bytes",
  "server-host.artifact-piece-verify.bytes",
  "server-host.asset-content-id.bytes",
  "server-host.deploy-envelope-hash.bytes",
  "server-host.nf-worker-boot.entry-hash.bytes",
  "project-service.deploy-envelope-hash.bytes",
  "project-service.published-file-hash.bytes",
  "service.server-claim-owner-hash.bytes",
  "service.transition-source-id.bytes",
  "service.interpreter-source-id.bytes",
  "program.native-data-module-part.hashed.bytes",
  "program.native-data-module-part.external-hashed.bytes",
  "program.native-data-index.hashed.bytes",
  "program.ui-artifact-hash.bytes",
  "program.ui-artifact.piece-bytes",
  "service.analysis-snapshot.parts.bytes",
  "program.linked-nf-program-id.bytes",
  "browser.native-data-hash.decode.bytes",
]);

export const isHashedByteCounter = (name) => HASHED_BYTE_COUNTERS.has(name);

/** Sum of the hashing byte counters in one `{ name: value }` counter object. */
export function hashedBytes(counters) {
  let total = 0;
  for (const [name, value] of Object.entries(counters ?? {})) {
    if (HASHED_BYTE_COUNTERS.has(name) && typeof value === "number") total += value;
  }
  return total;
}
