/** Canonical final-schema preparation codecs. No function in this module writes history. */

import { parseAdmissionConfigurationV1, type AdmissionConfigurationV1 } from "@karst/nf-core";
import { CANONICAL_DIGEST_BYTES, hashCanonicalId, uvarint } from "@karst/crypto";
import { reuseAssertEnabled } from "@karst/crypto/work";
import { ownShapeRowRules, shapeRowRulesKey } from "@karst/db/shape/misfits";
import { ownShapeRenames, shapeRenamesKey } from "@karst/db/shape/renames";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import {
  isProjectAssetMimeV2,
  PROJECT_ASSET_LIMITS_V2,
  projectAssetMimeForPathV2,
  type ProjectAssetMimeV2,
} from "@karst/nf-transform/project-asset-roster";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import {
  admitCanonicalProjectSourceDelta,
  decodeCanonicalProjectSourceDelta,
  decodeCompleteCanonicalProjectSource,
  encodeCanonicalProjectSourceDelta,
  encodeCompleteCanonicalProjectSource,
  verifyProjectSourceClosure,
  acceptedProjectRevisionIdV2 as canonicalAcceptedProjectRevisionIdV2,
  decodeCertifiedSourceTargetV1,
  encodeCertifiedSourceTargetV1,
  type ProjectSourceTreeV1,
} from "@karst/atlas";

import {
  canonicalProjectContentAcknowledgement,
  decodeProjectContentAcknowledgement,
  decodeCompleteCanonicalProjectAssetsV1,
  encodeCompleteCanonicalProjectAssetsV1,
  encodeFinalProjectHeadRefV2,
  encodeProjectContentAcknowledgement,
  encodeWorkspaceRevisionRefV2,
  savedProjectAssetV1,
  sharedSavedProjectAssetV1,
  type CompleteCanonicalProjectAssetsV1,
  type SavedProjectAssetV1,
} from "./project-preparation-foundation.js";
import {
  CanonicalReader,
  compareBytes,
  compareText,
  concatBytes,
  denseArray,
  exactByteRecord,
  exactRecord,
  immutableByteRecord,
  lengthPrefixedBytes,
  lengthPrefixedText,
  ownedBytes,
  requireCanonicalId,
  requireSafeInteger,
  requireText,
  sameBytes,
  writeIdDigest,
} from "./project-preparation-codec-internal.js";
import {
  DERIVATION_AUTHORITY_KINDS_V1,
  type AcceptedAuthoredSiteRootsV1,
  type AcceptedAdmissionProofV3,
  type AcceptedArtifactAuthorityIdsV1,
  type AcceptedOccurrenceEndpointV2,
  type AcceptedProjectRevisionV3,
  type AdmissionAssessmentV2,
  type AdmissionPolicyBasisV1,
  type CanonicalAssessmentDiagnosticV1,
  type CanonicalProjectAssetDeltaV1,
  type DerivationAuthorityKindV1,
  type DerivationAuthorityV1,
  type DerivedProjectManifestRefV2,
  type EcosystemCandidateIdentityV1,
  type NormalizedProjectRevisionRefV2,
  type PreparedProjectChangeKindV3,
  type PreparedRevisionV3,
  type PreparedStyleBindingV1,
  type ProjectAssetManifestV1,
  type ProjectAssetRefV1,
  type ProjectAssetTreeBranchV1,
  type ProjectAssetTreeChildV1,
  type ProjectAssetTreeLeafV1,
  type ProjectDeliveryIntentIdV4,
  type ProjectDeliveryIntentRootV4,
  type ProjectDeliveryIntentV4,
  type ProjectDeliveryInterpretedV1,
  type ProjectOpeningRequestV1,
  type ProjectSnapshotV3,
  type ProspectiveAcceptedOccurrenceProjectionV2,
  type ProspectiveAcceptedOccurrenceRequestV2,
  type ResolvedDerivationContextV1,
} from "./project-revision-values.js";

const INPUT_KINDS: readonly PreparedProjectChangeKindV3[] = [
  "source-change",
  "dependency",
  "asset-change",
];
const RESET_KINDS = ["none", "semantic-epoch", "candidate-envelope-compaction", "opening"] as const;
const SEMANTIC_FACT_KEYS = [
  "projectFactSnapshotId",
  "changedSeedRoot",
  "affectedClosureRoot",
  "readSetRoot",
  "impactReportId",
  "diagnosticRoot",
  "queryUseSiteRoot",
  "routerActionUseSiteRoot",
] as const;
const OWNED_ADMISSION_ASSESSMENTS_V1 = new WeakSet<object>();
const OWNED_ADMISSION_ASSESSMENT_BYTES_V1 = new WeakMap<object, Uint8Array>();
/** Values this module constructed or fully decoded; each is frozen and canonical. */
const OWNED_OCCURRENCE_REQUESTS_V2 = new WeakSet<object>();
const OWNED_OCCURRENCE_REQUEST_BYTES_V2 = new WeakMap<object, Uint8Array>();
const OWNED_PREPARED_REVISIONS_V3 = new WeakSet<object>();
const OWNED_PREPARED_REVISION_BYTES_V3 = new WeakMap<object, Uint8Array>();
const OWNED_DELIVERY_INTENTS_V4 = new WeakSet<object>();
function owned(registry: WeakSet<object>, value: unknown): boolean {
  return typeof value === "object" && value !== null && registry.has(value);
}
/** Whether this module constructed or fully decoded `value`, so it is canonical as it is. */
export function isOwnedProspectiveAcceptedOccurrenceRequestV2(
  value: ProspectiveAcceptedOccurrenceRequestV2,
): boolean {
  return owned(OWNED_OCCURRENCE_REQUESTS_V2, value);
}
/** Whether this module constructed or fully decoded `value`, so it is canonical as it is. */
export function isOwnedPreparedRevisionV3(value: PreparedRevisionV3): boolean {
  return owned(OWNED_PREPARED_REVISIONS_V3, value);
}
function remember<T extends object>(registry: WeakSet<object>, value: T): T {
  registry.add(value);
  return value;
}
/** The cached encoding itself, not a copy: callers only read it. */
function cachedEncoding(
  cache: WeakMap<object, Uint8Array>,
  value: object,
  encode: () => Uint8Array,
): Uint8Array {
  let bytes = cache.get(value);
  if (bytes === undefined) {
    bytes = encode();
    cache.set(value, bytes);
  }
  return bytes;
}
function cachedBytes(
  cache: WeakMap<object, Uint8Array>,
  value: object,
  encode: () => Uint8Array,
): Uint8Array {
  return new Uint8Array(cachedEncoding(cache, value, encode));
}

function optional(bytes: Uint8Array | undefined): Uint8Array {
  return bytes === undefined ? uvarint(0) : concatBytes([uvarint(1), bytes]);
}
function readOptional<T>(reader: CanonicalReader, field: string, read: () => T): T | undefined {
  const tag = reader.readUvarint(`${field}.presence`, 1);
  return tag === 0 ? undefined : read();
}
function recordId<P extends string>(
  prefix: P,
  domain: string,
  payload: Uint8Array,
): `${P}${string}` {
  return hashCanonicalId(
    prefix,
    concatBytes([lengthPrefixedText(domain), payload]),
  ) as `${P}${string}`;
}
function canonicalPath(value: unknown, label: string): string {
  const path = requireText(value, label, { nonempty: true });
  if (!isPortableLogicalPath(path))
    throw new TypeError(`${label} must be a canonical project path`);
  return path;
}
function exactIdRecord(bytes: Uint8Array, expected: () => Uint8Array): void {
  if (!sameBytes(bytes, expected())) throw new TypeError("canonical value does not re-encode");
}

export function derivationAuthorityComponentV1(
  input: {
    readonly revision: 1;
    readonly name: string;
    readonly version: string;
    readonly bytes: Uint8Array;
  },
  observeHash?: (bytes: number) => void,
): DerivationAuthorityV1["components"][number] {
  const name = requireText(input.name, "component.name", { nonempty: true });
  const version = requireText(input.version, "component.version", { nonempty: true });
  const bytes = ownedBytes(input.bytes, "component.bytes");
  const payload = concatBytes([
    lengthPrefixedText("derivation-authority-component-v1"),
    uvarint(1),
    lengthPrefixedText(name),
    lengthPrefixedText(version),
    lengthPrefixedBytes(bytes),
  ]);
  const contentId = hashCanonicalId("b3:", payload) as `b3:${string}`;
  observeHash?.(payload.byteLength);
  return immutableByteRecord({ revision: 1 as const, name, version, contentId }, bytes);
}

/**
 * Derivation authorities and contexts this module built, one set per kind. Each is deeply frozen
 * and its ids were hashed from its own fields, so nesting or encoding it derives no id again: a
 * restart builds the same context from these values several times, and each rebuild would hash
 * every component. A context is never taken as an authority, nor the reverse.
 */
const DERIVED_AUTHORITIES = new WeakSet<object>();
const DERIVED_CONTEXTS = new WeakSet<object>();

function authority(
  value: unknown,
  expectedKind?: DerivationAuthorityKindV1,
): DerivationAuthorityV1 {
  if (
    typeof value === "object" &&
    value !== null &&
    DERIVED_AUTHORITIES.has(value) &&
    (expectedKind === undefined || (value as DerivationAuthorityV1).kind === expectedKind)
  ) {
    return value as DerivationAuthorityV1;
  }
  const row = exactRecord(value, "derivation authority", [
    "revision",
    "kind",
    "authorityId",
    "components",
  ]);
  if (
    row.revision !== 1 ||
    !DERIVATION_AUTHORITY_KINDS_V1.includes(row.kind as never) ||
    (expectedKind !== undefined && row.kind !== expectedKind)
  )
    throw new TypeError("invalid derivation authority literal");
  const kind = row.kind as DerivationAuthorityKindV1;
  const components = denseArray(row.components, "authority components")
    .map((item) => {
      const part = exactByteRecord(item, "authority component", [
        "revision",
        "name",
        "version",
        "contentId",
        "bytes",
      ]);
      if (part.revision !== 1) throw new TypeError("authority component revision must be 1");
      const component = derivationAuthorityComponentV1({
        revision: 1,
        name: requireText(part.name, "component.name", { nonempty: true }),
        version: requireText(part.version, "component.version", { nonempty: true }),
        bytes: ownedBytes(part.bytes, "component.bytes"),
      });
      if (part.contentId !== "b3:" && part.contentId !== component.contentId) {
        throw new TypeError("derivation authority component id mismatch");
      }
      return component;
    })
    .sort((a, b) => compareText(a.name, b.name));
  if (
    components.length === 0 ||
    components.some((item, i) => i > 0 && item.name === components[i - 1]!.name)
  )
    throw new TypeError("authority components must be nonempty and unique");
  const payload = concatBytes([
    lengthPrefixedText("derivation-authority-v1"),
    uvarint(1),
    lengthPrefixedText(kind),
    uvarint(components.length),
    ...components.map((item) =>
      lengthPrefixedBytes(
        concatBytes([
          uvarint(1),
          lengthPrefixedText(item.name),
          lengthPrefixedText(item.version),
          lengthPrefixedText(item.contentId),
          lengthPrefixedBytes(item.bytes),
        ]),
      ),
    ),
  ]);
  const authorityId = hashCanonicalId("da1_b3:", payload) as `da1_b3:${string}`;
  if (row.authorityId !== "da1_b3:" && row.authorityId !== authorityId)
    throw new TypeError("derivation authority id mismatch");
  const derived = Object.freeze({
    revision: 1 as const,
    kind,
    authorityId,
    components: Object.freeze(components),
  });
  DERIVED_AUTHORITIES.add(derived);
  return derived;
}
export function derivationAuthorityV1<K extends DerivationAuthorityKindV1>(input: {
  readonly revision: 1;
  readonly kind: K;
  readonly components: readonly {
    readonly revision: 1;
    readonly name: string;
    readonly version: string;
    readonly bytes: Uint8Array;
  }[];
}): DerivationAuthorityV1<K> {
  return authority(
    {
      ...input,
      authorityId: "da1_b3:",
      components: input.components.map((part) => ({ ...part, contentId: "b3:" })),
    },
    input.kind,
  ) as DerivationAuthorityV1<K>;
}
export function encodeDerivationAuthorityV1(value: unknown): Uint8Array {
  const row = authority(value);
  return concatBytes([
    uvarint(1),
    lengthPrefixedText(row.kind),
    lengthPrefixedText(row.authorityId),
    uvarint(row.components.length),
    ...row.components.map((item) =>
      lengthPrefixedBytes(
        concatBytes([
          uvarint(1),
          lengthPrefixedText(item.name),
          lengthPrefixedText(item.version),
          lengthPrefixedText(item.contentId),
          lengthPrefixedBytes(item.bytes),
        ]),
      ),
    ),
  ]);
}
function decodeAuthority(
  bytes: Uint8Array,
  expectedKind?: DerivationAuthorityKindV1,
): DerivationAuthorityV1 {
  const r = new CanonicalReader(bytes, "derivation authority");
  if (r.readUvarint("revision", 1) !== 1)
    throw new TypeError("invalid derivation authority revision");
  const kind = r.readText("kind");
  const authorityId = r.readText("authorityId");
  const components = Array.from({ length: r.readUvarint("componentCount") }, (_, i) => {
    const p = new CanonicalReader(r.readBytes(`component.${i}`), "authority component");
    const value = {
      revision: p.readUvarint("revision"),
      name: p.readText("name"),
      version: p.readText("version"),
      contentId: p.readText("contentId"),
      bytes: p.readBytes("bytes"),
    };
    p.finish();
    return value;
  });
  const value = authority({ revision: 1, kind, authorityId, components }, expectedKind);
  r.finish();
  exactIdRecord(bytes, () => encodeDerivationAuthorityV1(value));
  return value;
}
export function decodeDerivationAuthorityV1(bytes: Uint8Array): DerivationAuthorityV1 {
  return decodeAuthority(bytes);
}

export const DEFAULT_ADMISSION_CONFIGURATION_V1: AdmissionConfigurationV1 = Object.freeze({
  defaultExecutor: Object.freeze({ client: "esm", server: "esm" }),
  interpreterProfile: "relaxed",
  ssr: false,
  candidateDiscoveryMode: "tailwind-scanner",
});

function canonicalAdmissionConfigurationV1(value: unknown): AdmissionConfigurationV1 {
  const configuration = parseAdmissionConfigurationV1(value);
  if (configuration === undefined) throw new TypeError("invalid admission configuration");
  return configuration;
}

/**
 * Revision 3: bit 1024 meant effects analysis on. Revision 4: bit 1024 means effects analysis off.
 * Revision 5: bit 128 is unused and refuses.
 */
const ADMISSION_CONFIGURATION_ENCODING_REVISION = 5;

export function encodeAdmissionConfigurationV1(value: unknown): Uint8Array {
  const row = canonicalAdmissionConfigurationV1(value);
  return concatBytes([
    uvarint(ADMISSION_CONFIGURATION_ENCODING_REVISION),
    uvarint(row.defaultExecutor.client === "esm" ? 0 : 1),
    uvarint(row.defaultExecutor.server === "esm" ? 0 : 1),
    uvarint(row.interpreterProfile === "relaxed" ? 0 : 1),
    uvarint(row.ssr ? 1 : 0),
    uvarint(row.candidateDiscoveryMode === "nf" ? 0 : 1),
    ...(optionalAdmissionFlags(row) === 0 ? [] : [uvarint(optionalAdmissionFlags(row))]),
    ...(row.routing === undefined
      ? []
      : [
          lengthPrefixedText(row.routing.directory),
          uvarint(row.routing.pages === "files" ? 0 : 1),
        ]),
  ]);
}

/**
 * Trailing bitmask, omitted when zero: maps=1, node imports=2, attachment hooks=4, compiled catalog
 * CSS=8, runtime tracking off=16, reactive journal=32, routing=64, autocommit HTTP handlers=256,
 * SQLite database engine=512, effects analysis off=1024; 128 is unused. Routing
 * appends its directory and page mode after the bitmask, so records without routing keep their
 * bytes.
 */
function optionalAdmissionFlags(row: AdmissionConfigurationV1): number {
  return (
    (row.authoredSourceMaps === true ? 1 : 0) |
    (row.nodeBuiltinImports === true ? 2 : 0) |
    (row.attachmentHooks === true ? 4 : 0) |
    (row.catalogCss === "compiled" ? 8 : 0) |
    (row.runtimeTracking === false ? 16 : 0) |
    (row.reactiveJournal === true ? 32 : 0) |
    (row.routing === undefined ? 0 : 64) |
    (row.commit === "autocommit" ? 256 : 0) |
    (row.databaseEngine === "sqlite" ? 512 : 0) |
    (row.effectsAnalysis === false ? 1024 : 0)
  );
}

export function decodeAdmissionConfigurationV1(bytes: Uint8Array): AdmissionConfigurationV1 {
  const reader = new CanonicalReader(bytes, "admission configuration");
  if (
    reader.readUvarint("revision", ADMISSION_CONFIGURATION_ENCODING_REVISION) !==
    ADMISSION_CONFIGURATION_ENCODING_REVISION
  )
    throw new TypeError("invalid admission configuration revision");
  const value = canonicalAdmissionConfigurationV1({
    defaultExecutor: {
      client: reader.readUvarint("defaultExecutor.client", 1) === 0 ? "esm" : "interpreter",
      server: reader.readUvarint("defaultExecutor.server", 1) === 0 ? "esm" : "interpreter",
    },
    interpreterProfile: reader.readUvarint("interpreterProfile", 1) === 0 ? "relaxed" : "strict",
    ssr: reader.readUvarint("ssr", 1) === 1,
    candidateDiscoveryMode:
      reader.readUvarint("candidateDiscoveryMode", 1) === 0 ? "nf" : "tailwind-scanner",
    ...(() => {
      if (reader.remaining() === 0) return {};
      const flags = reader.readUvarint("optionalFlags", 2047);
      return {
        authoredSourceMaps: (flags & 1) !== 0,
        nodeBuiltinImports: (flags & 2) !== 0,
        attachmentHooks: (flags & 4) !== 0,
        ...((flags & 8) !== 0 ? { catalogCss: "compiled" as const } : {}),
        ...((flags & 16) !== 0 ? { runtimeTracking: false as const } : {}),
        ...((flags & 32) !== 0 ? { reactiveJournal: true } : {}),
        ...((flags & 256) !== 0 ? { commit: "autocommit" as const } : {}),
        ...((flags & 512) !== 0 ? { databaseEngine: "sqlite" as const } : {}),
        ...((flags & 1024) !== 0 ? { effectsAnalysis: false as const } : {}),
        ...((flags & 64) !== 0
          ? {
              routing: {
                directory: reader.readText("routing.directory"),
                pages: reader.readUvarint("routing.pages", 1) === 0 ? "files" : "explicit",
              },
            }
          : {}),
      };
    })(),
  });
  reader.finish();
  exactIdRecord(bytes, () => encodeAdmissionConfigurationV1(value));
  return value;
}

export function sameAdmissionConfigurationV1(
  left: AdmissionConfigurationV1,
  right: AdmissionConfigurationV1,
): boolean {
  return sameBytes(encodeAdmissionConfigurationV1(left), encodeAdmissionConfigurationV1(right));
}

function contextPayload(input: Omit<ResolvedDerivationContextV1, "id">): Uint8Array {
  const row = exactRecord(input, "derivation context", [
    "revision",
    "admissionConfiguration",
    "parserCompiler",
    "catalogContracts",
    "importResolution",
    "correspondenceImpact",
    "claimExtraction",
    "authorityInputDerivation",
    "preparationAlgorithm",
  ]);
  if (row.revision !== 1) throw new TypeError("derivation context revision must be 1");
  const values = [
    authority(row.parserCompiler, "parser-compiler"),
    authority(row.catalogContracts, "catalog-contracts"),
    authority(row.importResolution, "import-resolution"),
    authority(row.correspondenceImpact, "correspondence-impact"),
    authority(row.claimExtraction, "claim-extraction"),
    authority(row.authorityInputDerivation, "authority-input-derivation"),
    authority(row.preparationAlgorithm, "preparation-algorithm"),
  ];
  return concatBytes([
    uvarint(1),
    lengthPrefixedBytes(encodeAdmissionConfigurationV1(row.admissionConfiguration)),
    ...values.map((item) => lengthPrefixedBytes(encodeDerivationAuthorityV1(item))),
  ]);
}
export function resolvedDerivationContextV1(
  inputValue: Omit<ResolvedDerivationContextV1, "id" | "admissionConfiguration"> & {
    readonly admissionConfiguration?: AdmissionConfigurationV1;
  },
): ResolvedDerivationContextV1 {
  const input = {
    ...inputValue,
    admissionConfiguration: canonicalAdmissionConfigurationV1(
      inputValue.admissionConfiguration ?? DEFAULT_ADMISSION_CONFIGURATION_V1,
    ),
  };
  const payload = contextPayload(input);
  const values = DERIVATION_AUTHORITY_KINDS_V1.map((kind, i) =>
    authority(
      (
        [
          input.parserCompiler,
          input.catalogContracts,
          input.importResolution,
          input.correspondenceImpact,
          input.claimExtraction,
          input.authorityInputDerivation,
          input.preparationAlgorithm,
        ] as const
      )[i],
      kind,
    ),
  );
  const context = Object.freeze({
    revision: 1 as const,
    admissionConfiguration: input.admissionConfiguration,
    parserCompiler: values[0] as ResolvedDerivationContextV1["parserCompiler"],
    catalogContracts: values[1] as ResolvedDerivationContextV1["catalogContracts"],
    importResolution: values[2] as ResolvedDerivationContextV1["importResolution"],
    correspondenceImpact: values[3] as ResolvedDerivationContextV1["correspondenceImpact"],
    claimExtraction: values[4] as ResolvedDerivationContextV1["claimExtraction"],
    authorityInputDerivation: values[5] as ResolvedDerivationContextV1["authorityInputDerivation"],
    preparationAlgorithm: values[6] as ResolvedDerivationContextV1["preparationAlgorithm"],
    id: recordId("dc1_b3:", "derivation-context-v1", payload),
  });
  DERIVED_CONTEXTS.add(context);
  return context;
}
export function encodeResolvedDerivationContextV1(value: ResolvedDerivationContextV1): Uint8Array {
  const row = exactRecord(value, "derivation context", [
    "revision",
    "id",
    "admissionConfiguration",
    "parserCompiler",
    "catalogContracts",
    "importResolution",
    "correspondenceImpact",
    "claimExtraction",
    "authorityInputDerivation",
    "preparationAlgorithm",
  ]);
  const input = {
    revision: row.revision as 1,
    admissionConfiguration: canonicalAdmissionConfigurationV1(row.admissionConfiguration),
    parserCompiler: row.parserCompiler as ResolvedDerivationContextV1["parserCompiler"],
    catalogContracts: row.catalogContracts as ResolvedDerivationContextV1["catalogContracts"],
    importResolution: row.importResolution as ResolvedDerivationContextV1["importResolution"],
    correspondenceImpact:
      row.correspondenceImpact as ResolvedDerivationContextV1["correspondenceImpact"],
    claimExtraction: row.claimExtraction as ResolvedDerivationContextV1["claimExtraction"],
    authorityInputDerivation:
      row.authorityInputDerivation as ResolvedDerivationContextV1["authorityInputDerivation"],
    preparationAlgorithm:
      row.preparationAlgorithm as ResolvedDerivationContextV1["preparationAlgorithm"],
  };
  const canonical = DERIVED_CONTEXTS.has(value) ? value : resolvedDerivationContextV1(input);
  if (canonical.id !== value.id) throw new TypeError("derivation context id mismatch");
  return concatBytes([
    lengthPrefixedText(canonical.id),
    lengthPrefixedText("derivation-context-v1"),
    contextPayload(input),
  ]);
}
export function decodeResolvedDerivationContextV1(bytes: Uint8Array): ResolvedDerivationContextV1 {
  const r = new CanonicalReader(bytes, "derivation context");
  const recorded = r.readText("id");
  if (r.readText("domain") !== "derivation-context-v1" || r.readUvarint("revision", 1) !== 1)
    throw new TypeError("invalid derivation context domain");
  const admissionConfiguration = decodeAdmissionConfigurationV1(
    r.readBytes("admissionConfiguration"),
  );
  const values = DERIVATION_AUTHORITY_KINDS_V1.map((kind, i) =>
    decodeAuthority(r.readBytes(`authority.${i}`), kind),
  );
  r.finish();
  const result = resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration,
    parserCompiler: values[0] as DerivationAuthorityV1<"parser-compiler">,
    catalogContracts: values[1] as DerivationAuthorityV1<"catalog-contracts">,
    importResolution: values[2] as DerivationAuthorityV1<"import-resolution">,
    correspondenceImpact: values[3] as DerivationAuthorityV1<"correspondence-impact">,
    claimExtraction: values[4] as DerivationAuthorityV1<"claim-extraction">,
    authorityInputDerivation: values[5] as DerivationAuthorityV1<"authority-input-derivation">,
    preparationAlgorithm: values[6] as DerivationAuthorityV1<"preparation-algorithm">,
  });
  if (result.id !== recorded) throw new TypeError("derivation context id mismatch");
  exactIdRecord(bytes, () => encodeResolvedDerivationContextV1(result));
  return result;
}

export function encodeProjectOpeningRequestV1(value: unknown): Uint8Array {
  const row = exactRecord(value, "project opening request", [
    "kind",
    "source",
    "assets",
    "derivationContext",
  ]);
  if (row.kind !== "project-opening") throw new TypeError("invalid project opening kind");
  return concatBytes([
    lengthPrefixedText("project-opening-request-v1"),
    uvarint(1),
    lengthPrefixedBytes(encodeCompleteCanonicalProjectSource(row.source as never)),
    lengthPrefixedBytes(encodeCompleteCanonicalProjectAssetsV1(row.assets)),
    lengthPrefixedBytes(
      encodeResolvedDerivationContextV1(row.derivationContext as ResolvedDerivationContextV1),
    ),
  ]);
}
export function decodeProjectOpeningRequestV1(bytes: Uint8Array): ProjectOpeningRequestV1 {
  const r = new CanonicalReader(bytes, "project opening request");
  if (r.readText("domain") !== "project-opening-request-v1" || r.readUvarint("revision", 1) !== 1)
    throw new TypeError("invalid project opening domain");
  const value = Object.freeze({
    kind: "project-opening" as const,
    source: decodeCompleteCanonicalProjectSource(r.readBytes("source")),
    assets: decodeCompleteCanonicalProjectAssetsV1(r.readBytes("assets")),
    derivationContext: decodeResolvedDerivationContextV1(r.readBytes("derivationContext")),
  });
  r.finish();
  exactIdRecord(bytes, () => encodeProjectOpeningRequestV1(value));
  return value;
}

export function encodeAdmissionPolicyBasisV1(value: unknown): Uint8Array {
  const row = exactRecord(value, "admission policy basis", [
    "revision",
    "gateRuleEpoch",
    "policyContextId",
  ]);
  if (row.revision !== 1) throw new TypeError("admission policy revision must be 1");
  return concatBytes([
    lengthPrefixedText("admission-policy-basis-v1"),
    uvarint(1),
    lengthPrefixedText(requireText(row.gateRuleEpoch, "gateRuleEpoch", { nonempty: true })),
    lengthPrefixedText(requireCanonicalId("b3:", row.policyContextId, "policyContextId")),
  ]);
}
export function decodeAdmissionPolicyBasisV1(bytes: Uint8Array): AdmissionPolicyBasisV1 {
  const r = new CanonicalReader(bytes, "admission policy basis");
  if (r.readText("domain") !== "admission-policy-basis-v1" || r.readUvarint("revision", 1) !== 1)
    throw new TypeError("invalid policy basis domain");
  const value = Object.freeze({
    revision: 1 as const,
    gateRuleEpoch: r.readText("gateRuleEpoch"),
    policyContextId: requireCanonicalId("b3:", r.readText("policyContextId"), "policyContextId"),
  });
  r.finish();
  exactIdRecord(bytes, () => encodeAdmissionPolicyBasisV1(value));
  return value;
}

function snapshot(value: unknown): ProjectSnapshotV3 {
  const row = exactRecord(value, "project snapshot", [
    "revision",
    "accepted",
    "head",
    "derivationContextId",
  ]);
  const accepted = exactRecord(row.accepted, "snapshot.accepted", [
    "acceptedRevisionId",
    "acceptedRecordId",
  ]);
  if (row.revision !== 3) throw new TypeError("snapshot revision must be 3");
  const head = decodeHead(encodeFinalProjectHeadRefV2(row.head));
  return Object.freeze({
    revision: 3,
    accepted: Object.freeze({
      acceptedRevisionId: requireCanonicalId(
        "apr2_b3:",
        accepted.acceptedRevisionId,
        "acceptedRevisionId",
      ),
      acceptedRecordId: requireCanonicalId(
        "aprr3_b3:",
        accepted.acceptedRecordId,
        "acceptedRecordId",
      ),
    }),
    head,
    derivationContextId: requireCanonicalId(
      "dc1_b3:",
      row.derivationContextId,
      "derivationContextId",
    ),
  });
}
function decodeHead(bytes: Uint8Array): ProjectSnapshotV3["head"] {
  const r = new CanonicalReader(bytes, "head");
  const value = Object.freeze({
    sessionId: r.readText("sessionId"),
    walEpoch: r.readText("walEpoch"),
    seq: r.readUvarint("seq"),
    projectId: requireCanonicalId("npr2_b3:", r.readText("projectId"), "projectId"),
  });
  r.finish();
  return value;
}
export function encodeProjectSnapshotV3(value: unknown): Uint8Array {
  const row = snapshot(value);
  return concatBytes([
    lengthPrefixedText("project-snapshot-v3"),
    uvarint(3),
    lengthPrefixedText(row.accepted.acceptedRevisionId),
    lengthPrefixedText(row.accepted.acceptedRecordId),
    lengthPrefixedBytes(encodeFinalProjectHeadRefV2(row.head)),
    lengthPrefixedText(row.derivationContextId),
  ]);
}
export function decodeProjectSnapshotV3(bytes: Uint8Array): ProjectSnapshotV3 {
  const r = new CanonicalReader(bytes, "project snapshot");
  if (r.readText("domain") !== "project-snapshot-v3" || r.readUvarint("revision", 3) !== 3)
    throw new TypeError("invalid snapshot domain");
  const value = snapshot({
    revision: 3,
    accepted: {
      acceptedRevisionId: r.readText("acceptedRevisionId"),
      acceptedRecordId: r.readText("acceptedRecordId"),
    },
    head: decodeHead(r.readBytes("head")),
    derivationContextId: r.readText("derivationContextId"),
  });
  r.finish();
  exactIdRecord(bytes, () => encodeProjectSnapshotV3(value));
  return value;
}
export function validateProjectSnapshotV3(
  value: ProjectSnapshotV3,
  accepted: AcceptedProjectRevisionV3,
): ProjectSnapshotV3 {
  const current = snapshot(value);
  if (
    current.accepted.acceptedRevisionId !== accepted.acceptedRevisionId ||
    current.accepted.acceptedRecordId !== accepted.acceptedRecordId ||
    !sameBytes(
      encodeFinalProjectHeadRefV2(current.head),
      encodeFinalProjectHeadRefV2(accepted.head),
    ) ||
    current.derivationContextId !== accepted.derivationAuthority.derivationContextId
  )
    throw new TypeError("project snapshot cross-reference mismatch");
  return current;
}

/**
 * The saved asset behind each asset an issued delta or request adds, by path. A record names an
 * added asset by content id; history writes its bytes once, as that asset's `asset` object, from
 * here. A value decoded from its record holds references only and has no entry.
 */
const ADDED_ASSETS = new WeakMap<object, ReadonlyMap<string, SavedProjectAssetV1>>();
const OWNED_ASSET_DELTAS_V1 = new WeakSet<object>();
/**
 * The saved assets `value` adds, by path (an opening's every asset, a successor's new or changed
 * ones), when this module issued it from their bytes; `undefined` for a value decoded from its
 * record.
 */
export function addedProjectAssetsV1(
  value: CanonicalProjectAssetDeltaV1 | ProspectiveAcceptedOccurrenceRequestV2,
): ReadonlyMap<string, SavedProjectAssetV1> | undefined {
  return ADDED_ASSETS.get(value);
}
const REF_KEYS = ["contentId", "byteLength", "mimeType"] as const;
/** An added asset's reference: given, or hashed from its bytes (`{ bytes }`) into `added`. */
function addedAssetRef(
  path: string,
  value: unknown,
  added: Map<string, SavedProjectAssetV1>,
): Omit<ProjectAssetRefV1, "path"> {
  if (typeof value === "object" && value !== null && "bytes" in value) {
    const record = exactByteRecord(value, "asset after", ["bytes"]);
    const saved = savedProjectAssetV1(path, ownedBytes(record.bytes, "asset bytes"));
    added.set(path, saved);
    return Object.freeze({
      contentId: saved.contentId,
      byteLength: saved.byteLength,
      mimeType: saved.mimeType,
    });
  }
  const { path: _path, ...ref } = assetRef({ ...exactRecord(value, "asset ref", REF_KEYS), path });
  return Object.freeze(ref);
}
function assetBefore(value: unknown): Omit<ProjectAssetRefV1, "path"> | null {
  if (value === null) return null;
  const row = exactRecord(value, "asset before", REF_KEYS);
  if (!isProjectAssetMimeV2(row.mimeType)) throw new TypeError("invalid asset MIME");
  return Object.freeze({
    contentId: requireCanonicalId("pa1_b3:", row.contentId, "asset contentId"),
    byteLength: requireSafeInteger(row.byteLength, "asset byteLength"),
    mimeType: row.mimeType,
  });
}
/**
 * The canonical delta. Each `after` is a reference or, from a caller that holds them, the asset's
 * bytes (`{ bytes }`), hashed into its reference and kept for history ({@link addedProjectAssetsV1}).
 */
export function canonicalProjectAssetDeltaV1(value: unknown): CanonicalProjectAssetDeltaV1 {
  if (owned(OWNED_ASSET_DELTAS_V1, value)) return value as CanonicalProjectAssetDeltaV1;
  const row = exactRecord(value, "asset delta", ["revision", "fromAssetManifestId", "mutations"]);
  if (row.revision !== 1) throw new TypeError("asset delta revision must be 1");
  const added = new Map<string, SavedProjectAssetV1>();
  const mutations = denseArray(row.mutations, "asset mutations").map((item) => {
    const mutation = exactRecord(item, "asset mutation", ["path", "before", "after"]);
    const path = canonicalPath(mutation.path, "asset path");
    const before = assetBefore(mutation.before);
    const after = mutation.after === null ? null : addedAssetRef(path, mutation.after, added);
    if (
      before !== null &&
      after !== null &&
      before.contentId === after.contentId &&
      before.byteLength === after.byteLength
    )
      throw new TypeError("unchanged asset mutation is noncanonical");
    if (before === null && after === null)
      throw new TypeError("asset mutation cannot be absent on both sides");
    return Object.freeze({ path, before, after });
  });
  for (let i = 1; i < mutations.length; i += 1)
    if (compareText(mutations[i - 1]!.path, mutations[i]!.path) >= 0)
      throw new TypeError("asset mutations must be sorted and unique");
  const delta = remember(
    OWNED_ASSET_DELTAS_V1,
    Object.freeze({
      revision: 1 as const,
      fromAssetManifestId: requireCanonicalId(
        "pam1_b3:",
        row.fromAssetManifestId,
        "fromAssetManifestId",
      ),
      mutations: Object.freeze(mutations),
    }),
  );
  if (added.size > 0) ADDED_ASSETS.set(delta, added);
  return delta;
}
function encodeAssetRef(value: Omit<ProjectAssetRefV1, "path">): Uint8Array {
  return concatBytes([
    lengthPrefixedText(value.contentId),
    uvarint(value.byteLength),
    lengthPrefixedText(value.mimeType),
  ]);
}
function decodeAssetRef(r: CanonicalReader, label: string) {
  return {
    contentId: r.readText(`${label}.contentId`),
    byteLength: r.readUvarint(`${label}.byteLength`),
    mimeType: r.readText(`${label}.mimeType`),
  };
}
/** Each side of a mutation is a reference: the delta records no asset bytes. */
export function encodeCanonicalProjectAssetDeltaV1(value: unknown): Uint8Array {
  const row = canonicalProjectAssetDeltaV1(value);
  return concatBytes([
    lengthPrefixedText("canonical-project-asset-delta-v2"),
    uvarint(2),
    lengthPrefixedText(row.fromAssetManifestId),
    uvarint(row.mutations.length),
    ...row.mutations.map((mutation) =>
      lengthPrefixedBytes(
        concatBytes([
          lengthPrefixedText(mutation.path),
          ...[mutation.before, mutation.after].map((side) =>
            side === null ? uvarint(0) : concatBytes([uvarint(1), encodeAssetRef(side)]),
          ),
        ]),
      ),
    ),
  ]);
}
export function decodeCanonicalProjectAssetDeltaV1(
  bytes: Uint8Array,
): CanonicalProjectAssetDeltaV1 {
  const r = new CanonicalReader(bytes, "asset delta");
  if (
    r.readText("domain") !== "canonical-project-asset-delta-v2" ||
    r.readUvarint("revision", 2) !== 2
  )
    throw new TypeError("invalid asset delta domain");
  const fromAssetManifestId = r.readText("fromAssetManifestId");
  const mutations = Array.from({ length: r.readUvarint("mutationCount") }, (_, i) => {
    const m = new CanonicalReader(r.readBytes(`mutation.${i}`), "asset mutation");
    const path = m.readText("path");
    const before = m.readUvarint("before.presence", 1) === 0 ? null : decodeAssetRef(m, "before");
    const after = m.readUvarint("after.presence", 1) === 0 ? null : decodeAssetRef(m, "after");
    m.finish();
    return { path, before, after };
  });
  r.finish();
  const result = canonicalProjectAssetDeltaV1({ revision: 1, fromAssetManifestId, mutations });
  exactIdRecord(bytes, () => encodeCanonicalProjectAssetDeltaV1(result));
  return result;
}

function assetRef(value: unknown): Omit<ProjectAssetTreeLeafV1, "kind" | "id"> {
  const row = exactRecord(value, "asset ref", ["path", "contentId", "byteLength", "mimeType"]);
  if (!isProjectAssetMimeV2(row.mimeType)) throw new TypeError("invalid asset MIME");
  const mimeType = row.mimeType;
  const path = canonicalPath(row.path, "asset.path");
  if (projectAssetMimeForPathV2(path) !== mimeType)
    throw new TypeError("asset path suffix and MIME must agree");
  return Object.freeze({
    path,
    contentId: requireCanonicalId("pa1_b3:", row.contentId, "asset.contentId"),
    byteLength: requireSafeInteger(row.byteLength, "asset.byteLength", { positive: true }),
    mimeType,
  });
}
function assetLeafPayload(value: unknown): Uint8Array {
  const row = assetRef(value);
  return concatBytes([
    lengthPrefixedText("project-asset-tree-leaf-v2"),
    uvarint(2),
    lengthPrefixedText(row.path),
    lengthPrefixedText(row.contentId),
    uvarint(row.byteLength),
    lengthPrefixedText(row.mimeType),
  ]);
}
export function projectAssetTreeLeafV1(
  value: Omit<ProjectAssetTreeLeafV1, "kind" | "id">,
): ProjectAssetTreeLeafV1 {
  const row = assetRef(value);
  return Object.freeze({
    kind: "leaf",
    id: hashCanonicalId("paml1_b3:", assetLeafPayload(row)) as `paml1_b3:${string}`,
    ...row,
  });
}
export function encodeProjectAssetTreeLeafV1(value: ProjectAssetTreeLeafV1): Uint8Array {
  const row = exactRecord(value, "asset leaf", [
    "kind",
    "id",
    "path",
    "contentId",
    "byteLength",
    "mimeType",
  ]);
  if (row.kind !== "leaf") throw new TypeError("invalid asset leaf kind");
  const input = {
    path: row.path as string,
    contentId: row.contentId as `pa1_b3:${string}`,
    byteLength: row.byteLength as number,
    mimeType: row.mimeType as ProjectAssetMimeV2,
  };
  const canonical = projectAssetTreeLeafV1(input);
  if (canonical.id !== value.id) throw new TypeError("asset leaf id mismatch");
  return concatBytes([
    lengthPrefixedText(canonical.id),
    lengthPrefixedBytes(assetLeafPayload(input)),
  ]);
}
export function decodeProjectAssetTreeLeafV1(bytes: Uint8Array): ProjectAssetTreeLeafV1 {
  const r = new CanonicalReader(bytes, "asset leaf");
  const recorded = r.readText("id");
  const payload = new CanonicalReader(r.readBytes("payload"), "asset leaf payload");
  r.finish();
  if (
    payload.readText("domain") !== "project-asset-tree-leaf-v2" ||
    payload.readUvarint("revision", 2) !== 2
  )
    throw new TypeError("invalid asset leaf domain");
  const result = projectAssetTreeLeafV1({
    path: payload.readText("path"),
    contentId: payload.readText("contentId") as `pa1_b3:${string}`,
    byteLength: payload.readUvarint("byteLength"),
    mimeType: payload.readText("mimeType") as ProjectAssetMimeV2,
  });
  payload.finish();
  if (result.id !== recorded) throw new TypeError("asset leaf id mismatch");
  exactIdRecord(bytes, () => encodeProjectAssetTreeLeafV1(result));
  return result;
}
function assetChildren(value: unknown): readonly ProjectAssetTreeChildV1[] {
  const children = denseArray(value, "asset children").map((item) => {
    const row = exactRecord(item, "asset child", [
      "firstPath",
      "lastPath",
      "assetCount",
      "totalByteLength",
      "nodeId",
    ]);
    const nodeId =
      typeof row.nodeId === "string" && row.nodeId.startsWith("paml1_b3:")
        ? requireCanonicalId("paml1_b3:", row.nodeId, "nodeId")
        : requireCanonicalId("pamb1_b3:", row.nodeId, "nodeId");
    return Object.freeze({
      firstPath: canonicalPath(row.firstPath, "firstPath"),
      lastPath: canonicalPath(row.lastPath, "lastPath"),
      assetCount: requireSafeInteger(row.assetCount, "assetCount", { positive: true }),
      totalByteLength: requireSafeInteger(row.totalByteLength, "totalByteLength", {
        positive: true,
      }),
      nodeId,
    });
  });
  if (children.length !== 2) throw new TypeError("asset branch requires exactly two children");
  return Object.freeze(children);
}
function assetTreeKey(path: string): Uint8Array {
  return new TextEncoder().encode(
    hashCanonicalId(
      "b3:",
      concatBytes([
        lengthPrefixedText("project-asset-tree-key-v1"),
        uvarint(1),
        lengthPrefixedText(path),
      ]),
    ),
  );
}
function assetBit(key: Uint8Array, index: number): number {
  if (index >= key.length * 8) throw new TypeError("asset split exceeds key width");
  return (key[Math.floor(index / 8)]! >>> (7 - (index % 8))) & 1;
}
function assetFirstDifference(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length) * 8; i += 1)
    if (assetBit(a, i) !== assetBit(b, i)) return i;
  throw new TypeError("asset tree key collision");
}
function assetBranchPayload(value: Omit<ProjectAssetTreeBranchV1, "kind" | "id">): Uint8Array {
  const row = exactRecord(value, "asset branch", [
    "splitBit",
    "assetCount",
    "totalByteLength",
    "children",
  ]);
  const children = assetChildren(row.children);
  const splitBit = requireSafeInteger(row.splitBit, "splitBit");
  const assetCount = requireSafeInteger(row.assetCount, "assetCount", { positive: true });
  const totalByteLength = requireSafeInteger(row.totalByteLength, "totalByteLength", {
    positive: true,
  });
  const lm = assetTreeKey(children[0]!.firstPath),
    lx = assetTreeKey(children[0]!.lastPath),
    rm = assetTreeKey(children[1]!.firstPath),
    rx = assetTreeKey(children[1]!.lastPath);
  if (
    assetCount !== children.reduce((n, c) => n + c.assetCount, 0) ||
    totalByteLength !== children.reduce((n, c) => n + c.totalByteLength, 0) ||
    compareBytes(lm, lx) > 0 ||
    compareBytes(lx, rm) >= 0 ||
    compareBytes(rm, rx) > 0 ||
    assetFirstDifference(lm, rx) !== splitBit ||
    assetBit(lm, splitBit) !== 0 ||
    assetBit(lx, splitBit) !== 0 ||
    assetBit(rm, splitBit) !== 1 ||
    assetBit(rx, splitBit) !== 1
  )
    throw new TypeError("asset branch radix split or aggregate mismatch");
  return concatBytes([
    lengthPrefixedText("project-asset-tree-branch-v1"),
    uvarint(1),
    uvarint(splitBit),
    uvarint(assetCount),
    uvarint(totalByteLength),
    ...children.map((c) =>
      lengthPrefixedBytes(
        concatBytes([
          lengthPrefixedText(c.firstPath),
          lengthPrefixedText(c.lastPath),
          uvarint(c.assetCount),
          uvarint(c.totalByteLength),
          lengthPrefixedText(c.nodeId),
        ]),
      ),
    ),
  ]);
}
export function projectAssetTreeBranchV1(
  value: Omit<ProjectAssetTreeBranchV1, "kind" | "id">,
): ProjectAssetTreeBranchV1 {
  const payload = assetBranchPayload(value);
  return Object.freeze({
    kind: "branch",
    id: hashCanonicalId("pamb1_b3:", payload) as `pamb1_b3:${string}`,
    splitBit: value.splitBit,
    assetCount: value.assetCount,
    totalByteLength: value.totalByteLength,
    children: assetChildren(value.children),
  });
}
export function encodeProjectAssetTreeBranchV1(value: ProjectAssetTreeBranchV1): Uint8Array {
  const row = exactRecord(value, "asset branch", [
    "kind",
    "id",
    "splitBit",
    "assetCount",
    "totalByteLength",
    "children",
  ]);
  if (row.kind !== "branch") throw new TypeError("invalid asset branch kind");
  const input = {
    splitBit: row.splitBit as number,
    assetCount: row.assetCount as number,
    totalByteLength: row.totalByteLength as number,
    children: row.children as readonly ProjectAssetTreeChildV1[],
  };
  const canonical = projectAssetTreeBranchV1(input);
  if (canonical.id !== value.id) throw new TypeError("asset branch id mismatch");
  return concatBytes([
    lengthPrefixedText(canonical.id),
    lengthPrefixedBytes(assetBranchPayload(input)),
  ]);
}
export function decodeProjectAssetTreeBranchV1(bytes: Uint8Array): ProjectAssetTreeBranchV1 {
  const outer = new CanonicalReader(bytes, "asset branch");
  const recorded = outer.readText("id");
  const payload = new CanonicalReader(outer.readBytes("payload"), "asset branch payload");
  outer.finish();
  if (
    payload.readText("domain") !== "project-asset-tree-branch-v1" ||
    payload.readUvarint("revision", 1) !== 1
  )
    throw new TypeError("invalid asset branch domain");
  const splitBit = payload.readUvarint("splitBit");
  const assetCount = payload.readUvarint("assetCount");
  const totalByteLength = payload.readUvarint("totalByteLength");
  const children = Array.from({ length: 2 }, (_, i) => {
    const child = new CanonicalReader(payload.readBytes(`child.${i}`), "asset branch child");
    const value = {
      firstPath: child.readText("firstPath"),
      lastPath: child.readText("lastPath"),
      assetCount: child.readUvarint("assetCount"),
      totalByteLength: child.readUvarint("totalByteLength"),
      nodeId: child.readText("nodeId"),
    };
    child.finish();
    return value;
  });
  payload.finish();
  const result = projectAssetTreeBranchV1({
    splitBit,
    assetCount,
    totalByteLength,
    children: children as readonly ProjectAssetTreeChildV1[],
  });
  if (result.id !== recorded) throw new TypeError("asset branch id mismatch");
  exactIdRecord(bytes, () => encodeProjectAssetTreeBranchV1(result));
  return result;
}
export function projectAssetTreeChildV1(
  node: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
): ProjectAssetTreeChildV1 {
  return node.kind === "leaf"
    ? Object.freeze({
        firstPath: node.path,
        lastPath: node.path,
        assetCount: 1,
        totalByteLength: node.byteLength,
        nodeId: node.id,
      })
    : Object.freeze({
        firstPath: node.children[0]!.firstPath,
        lastPath: node.children[1]!.lastPath,
        assetCount: node.assetCount,
        totalByteLength: node.totalByteLength,
        nodeId: node.id,
      });
}
export function validateProjectAssetTreeBranchV1(
  value: ProjectAssetTreeBranchV1,
  left: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
  right: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
): ProjectAssetTreeBranchV1 {
  const branch = decodeProjectAssetTreeBranchV1(encodeProjectAssetTreeBranchV1(value));
  const expected = [projectAssetTreeChildV1(left), projectAssetTreeChildV1(right)];
  if (
    branch.children.some(
      (child, i) =>
        child.firstPath !== expected[i]!.firstPath ||
        child.lastPath !== expected[i]!.lastPath ||
        child.assetCount !== expected[i]!.assetCount ||
        child.totalByteLength !== expected[i]!.totalByteLength ||
        child.nodeId !== expected[i]!.nodeId,
    ) ||
    (left.kind === "branch" && left.splitBit <= branch.splitBit) ||
    (right.kind === "branch" && right.splitBit <= branch.splitBit)
  )
    throw new TypeError("asset branch child cross-reference mismatch");
  return branch;
}
export function buildProjectAssetTreeV1(
  values: readonly Omit<ProjectAssetTreeLeafV1, "kind" | "id">[],
  observeNodeWritten?: (
    nodeId: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"],
  ) => void,
): {
  readonly root: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null;
  readonly nodes: readonly (ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1)[];
} {
  const keyed = values
    .map((value) => {
      const node = projectAssetTreeLeafV1({
        path: value.path,
        contentId: value.contentId,
        byteLength: value.byteLength,
        mimeType: value.mimeType,
      });
      observeNodeWritten?.(node.id);
      return { key: assetTreeKey(node.path), node };
    })
    .sort((a, b) => compareBytes(a.key, b.key));
  for (let i = 1; i < keyed.length; i += 1) {
    if (compareBytes(keyed[i - 1]!.key, keyed[i]!.key) === 0) {
      throw new TypeError("duplicate or colliding asset path");
    }
  }
  const nodes: (ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1)[] = keyed.map((row) => row.node);
  const build = (rows: typeof keyed): ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 => {
    if (rows.length === 1) return rows[0]!.node;
    const splitBit = assetFirstDifference(rows[0]!.key, rows[rows.length - 1]!.key);
    const at = rows.findIndex((row) => assetBit(row.key, splitBit) === 1);
    if (at <= 0) throw new TypeError("noncanonical asset radix split");
    const left = build(rows.slice(0, at));
    const right = build(rows.slice(at));
    const branch = projectAssetTreeBranchV1({
      splitBit,
      assetCount: rows.length,
      totalByteLength:
        (left.kind === "leaf" ? left.byteLength : left.totalByteLength) +
        (right.kind === "leaf" ? right.byteLength : right.totalByteLength),
      children: [projectAssetTreeChildV1(left), projectAssetTreeChildV1(right)],
    });
    nodes.push(branch);
    observeNodeWritten?.(branch.id);
    return branch;
  };
  const root = keyed.length === 0 ? null : build(keyed);
  return Object.freeze({
    root,
    nodes: Object.freeze(nodes.sort((a, b) => compareText(a.id, b.id))),
  });
}
/** Update the canonical asset Patricia tree along only the mutated search paths. */
export function updateProjectAssetTreeV1(
  priorRoot: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null,
  resolvePrior: (
    id: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"],
  ) => ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
  mutations: readonly {
    readonly path: string;
    readonly after: Omit<ProjectAssetTreeLeafV1, "kind" | "id"> | null;
  }[],
  observe: (operation: {
    readonly kind: "project-asset-tree-node-read";
    readonly nodeId: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"];
  }) => void = () => {},
  observeNodeWritten?: (
    nodeId: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"],
  ) => void,
): {
  readonly root: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null;
  readonly changedNodes: readonly (ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1)[];
  readonly nodesRead: number;
} {
  const installed = new Map<string, ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1>();
  const changed = new Map<string, ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1>();
  let nodesRead = 0;
  const remember = <T extends ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1>(node: T): T => {
    installed.set(node.id, node);
    changed.set(node.id, node);
    observeNodeWritten?.(node.id);
    return node;
  };
  const resolve = (id: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"]) => {
    nodesRead += 1;
    observe({ kind: "project-asset-tree-node-read", nodeId: id });
    return installed.get(id) ?? resolvePrior(id);
  };
  const firstPath = (node: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1): string =>
    node.kind === "leaf" ? node.path : node.children[0]!.firstPath;
  const aggregate = (node: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1) => ({
    count: node.kind === "leaf" ? 1 : node.assetCount,
    bytes: node.kind === "leaf" ? node.byteLength : node.totalByteLength,
  });
  const branch = (
    splitBit: number,
    left: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
    right: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
  ) => {
    const leftAggregate = aggregate(left);
    const rightAggregate = aggregate(right);
    return remember(
      projectAssetTreeBranchV1({
        splitBit,
        assetCount: leftAggregate.count + rightAggregate.count,
        totalByteLength: leftAggregate.bytes + rightAggregate.bytes,
        children: [projectAssetTreeChildV1(left), projectAssetTreeChildV1(right)],
      }),
    );
  };
  const update = (
    node: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
    path: string,
    key: Uint8Array,
    after: ProjectAssetTreeLeafV1 | null,
  ): ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null => {
    if (node.kind === "leaf") {
      if (node.path === path) return after;
      if (after === null) throw new TypeError("asset deletion path is absent");
      const splitBit = assetFirstDifference(assetTreeKey(node.path), key);
      return assetBit(key, splitBit) === 0
        ? branch(splitBit, after, node)
        : branch(splitBit, node, after);
    }
    const representativeKey = assetTreeKey(firstPath(node));
    const outerSplit =
      compareBytes(representativeKey, key) === 0
        ? Number.POSITIVE_INFINITY
        : assetFirstDifference(representativeKey, key);
    if (outerSplit < node.splitBit) {
      if (after === null) throw new TypeError("asset deletion path is absent");
      return assetBit(key, outerSplit) === 0
        ? branch(outerSplit, after, node)
        : branch(outerSplit, node, after);
    }
    const side = assetBit(key, node.splitBit);
    const selected = resolve(node.children[side]!.nodeId);
    const replacement = update(selected, path, key, after);
    if (replacement === null) return resolve(node.children[1 - side]!.nodeId);
    const other = resolve(node.children[1 - side]!.nodeId);
    return side === 0
      ? branch(node.splitBit, replacement, other)
      : branch(node.splitBit, other, replacement);
  };
  let root = priorRoot;
  for (const mutation of mutations) {
    const after = mutation.after === null ? null : remember(projectAssetTreeLeafV1(mutation.after));
    if (root === null) {
      if (after === null) throw new TypeError("asset deletion path is absent");
      root = after;
    } else {
      nodesRead += 1;
      observe({ kind: "project-asset-tree-node-read", nodeId: root.id });
      root = update(root, mutation.path, assetTreeKey(mutation.path), after);
    }
  }
  return Object.freeze({
    root,
    changedNodes: Object.freeze([...changed.values()].sort((a, b) => compareText(a.id, b.id))),
    nodesRead,
  });
}
export function projectAssetRootIdV1(
  node: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1,
): `pamr1_b3:${string}` {
  const bytes =
    node.kind === "leaf"
      ? encodeProjectAssetTreeLeafV1(node)
      : encodeProjectAssetTreeBranchV1(node);
  return hashCanonicalId(
    "pamr1_b3:",
    concatBytes([
      lengthPrefixedText("project-asset-tree-root-v1"),
      uvarint(1),
      lengthPrefixedText(node.id),
      lengthPrefixedBytes(bytes),
    ]),
  ) as `pamr1_b3:${string}`;
}

export function projectAssetManifestV1(
  input: Omit<ProjectAssetManifestV1, "manifestId">,
): ProjectAssetManifestV1 {
  const row = exactRecord(input, "asset manifest", [
    "revision",
    "assetCount",
    "totalByteLength",
    "root",
  ]);
  if (row.revision !== 1) throw new TypeError("asset manifest revision must be 1");
  const assetCount = requireSafeInteger(row.assetCount, "assetCount");
  const totalByteLength = requireSafeInteger(row.totalByteLength, "totalByteLength");
  const root = row.root === null ? null : requireCanonicalId("pamr1_b3:", row.root, "root");
  if ((assetCount === 0) !== (root === null) || (assetCount === 0) !== (totalByteLength === 0))
    throw new TypeError("asset manifest aggregate mismatch");
  const payload = concatBytes([
    uvarint(1),
    uvarint(assetCount),
    uvarint(totalByteLength),
    root === null ? uvarint(0) : concatBytes([uvarint(1), lengthPrefixedText(root)]),
  ]);
  return Object.freeze({
    revision: 1,
    manifestId: recordId("pam1_b3:", "project-asset-manifest-v1", payload),
    assetCount,
    totalByteLength,
    root,
  });
}
export function encodeProjectAssetManifestV1(value: ProjectAssetManifestV1): Uint8Array {
  const row = exactRecord(value, "asset manifest", [
    "revision",
    "manifestId",
    "assetCount",
    "totalByteLength",
    "root",
  ]);
  const canonical = projectAssetManifestV1({
    revision: row.revision as 1,
    assetCount: row.assetCount as number,
    totalByteLength: row.totalByteLength as number,
    root: row.root as `pamr1_b3:${string}` | null,
  });
  if (canonical.manifestId !== value.manifestId) throw new TypeError("asset manifest id mismatch");
  return concatBytes([
    lengthPrefixedText(value.manifestId),
    lengthPrefixedText("project-asset-manifest-v1"),
    uvarint(1),
    uvarint(value.assetCount),
    uvarint(value.totalByteLength),
    value.root === null ? uvarint(0) : concatBytes([uvarint(1), lengthPrefixedText(value.root)]),
  ]);
}
export function decodeProjectAssetManifestV1(bytes: Uint8Array): ProjectAssetManifestV1 {
  const r = new CanonicalReader(bytes, "asset manifest");
  const recorded = r.readText("manifestId");
  if (r.readText("domain") !== "project-asset-manifest-v1" || r.readUvarint("revision", 1) !== 1)
    throw new TypeError("invalid asset manifest domain");
  const assetCount = r.readUvarint("assetCount");
  const totalByteLength = r.readUvarint("totalByteLength");
  const root = r.readUvarint("root.presence", 1) === 0 ? null : r.readText("root");
  r.finish();
  const result = projectAssetManifestV1({
    revision: 1,
    assetCount,
    totalByteLength,
    root: root as `pamr1_b3:${string}` | null,
  });
  if (result.manifestId !== recorded) throw new TypeError("asset manifest id mismatch");
  exactIdRecord(bytes, () => encodeProjectAssetManifestV1(result));
  return result;
}
export function validateProjectAssetManifestV1(
  value: ProjectAssetManifestV1,
  root: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null,
): ProjectAssetManifestV1 {
  const manifest = decodeProjectAssetManifestV1(encodeProjectAssetManifestV1(value));
  if (root === null) {
    if (manifest.root !== null) throw new TypeError("asset manifest root is unavailable");
    return manifest;
  }
  const rootId = projectAssetRootIdV1(root);
  const assetCount = root.kind === "leaf" ? 1 : root.assetCount;
  const totalByteLength = root.kind === "leaf" ? root.byteLength : root.totalByteLength;
  if (
    manifest.root !== rootId ||
    manifest.assetCount !== assetCount ||
    manifest.totalByteLength !== totalByteLength
  )
    throw new TypeError("asset manifest root cross-reference mismatch");
  return manifest;
}

function normalizedRef(value: unknown): NormalizedProjectRevisionRefV2 {
  const row = exactRecord(value, "normalized project", [
    "revision",
    "normalizedProjectRevisionId",
    "normalizationRevision",
    "identityCodecRevision",
    "leafCount",
    "root",
  ]);
  if (row.revision !== 2 || row.identityCodecRevision !== "normalized-project-persistent/3")
    throw new TypeError("invalid normalized project literal");
  const leafCount = requireSafeInteger(row.leafCount, "leafCount");
  const root = row.root === null ? null : requireCanonicalId("nprr2_b3:", row.root, "root");
  if ((leafCount === 0) !== (root === null))
    throw new TypeError("normalized project root/count mismatch");
  return Object.freeze({
    revision: 2,
    normalizedProjectRevisionId: requireCanonicalId(
      "npr2_b3:",
      row.normalizedProjectRevisionId,
      "normalizedProjectRevisionId",
    ),
    normalizationRevision: requireText(row.normalizationRevision, "normalizationRevision", {
      nonempty: true,
    }),
    identityCodecRevision: "normalized-project-persistent/3",
    leafCount,
    root,
  });
}
function encodeNormalizedRef(value: unknown): Uint8Array {
  const row = normalizedRef(value);
  return concatBytes([
    uvarint(2),
    lengthPrefixedText(row.normalizedProjectRevisionId),
    lengthPrefixedText(row.normalizationRevision),
    lengthPrefixedText(row.identityCodecRevision),
    uvarint(row.leafCount),
    row.root === null ? uvarint(0) : concatBytes([uvarint(1), lengthPrefixedText(row.root)]),
  ]);
}
function decodeNormalizedRef(bytes: Uint8Array): NormalizedProjectRevisionRefV2 {
  const r = new CanonicalReader(bytes, "normalized project");
  const revision = r.readUvarint("revision", 2);
  const value = normalizedRef({
    revision,
    normalizedProjectRevisionId: r.readText("normalizedProjectRevisionId"),
    normalizationRevision: r.readText("normalizationRevision"),
    identityCodecRevision: r.readText("identityCodecRevision"),
    leafCount: r.readUvarint("leafCount"),
    root: r.readUvarint("root.presence", 1) === 0 ? null : r.readText("root"),
  });
  r.finish();
  exactIdRecord(bytes, () => encodeNormalizedRef(value));
  return value;
}
function derivedRef(value: unknown): DerivedProjectManifestRefV2 {
  const row = exactRecord(value, "derived manifest", [
    "revision",
    "manifestId",
    "normalizedProjectRevisionId",
    "normalizationRevision",
    "identityCodecRevision",
    "leafCount",
    "root",
  ]);
  const normalized = normalizedRef({
    revision: row.revision,
    normalizedProjectRevisionId: row.normalizedProjectRevisionId,
    normalizationRevision: row.normalizationRevision,
    identityCodecRevision: row.identityCodecRevision,
    leafCount: row.leafCount,
    root: row.root,
  });
  return Object.freeze({
    ...normalized,
    manifestId: requireCanonicalId("dm2_b3:", row.manifestId, "manifestId"),
  });
}
function encodeDerivedRef(value: unknown): Uint8Array {
  const row = derivedRef(value);
  return concatBytes([
    lengthPrefixedText(row.manifestId),
    lengthPrefixedBytes(
      encodeNormalizedRef({
        revision: row.revision,
        normalizedProjectRevisionId: row.normalizedProjectRevisionId,
        normalizationRevision: row.normalizationRevision,
        identityCodecRevision: row.identityCodecRevision,
        leafCount: row.leafCount,
        root: row.root,
      }),
    ),
  ]);
}
function decodeDerivedRef(bytes: Uint8Array): DerivedProjectManifestRefV2 {
  const r = new CanonicalReader(bytes, "derived manifest");
  const manifestId = r.readText("manifestId");
  const normalized = decodeNormalizedRef(r.readBytes("normalized"));
  r.finish();
  return derivedRef({ ...normalized, manifestId });
}

function ecosystem(value: unknown): EcosystemCandidateIdentityV1 {
  const row = exactRecord(value, "ecosystem candidate", [
    "revision",
    "ecosystemCandidateDigest",
    "installedGraphIdentity",
    "sortedRequestedSpecifiers",
    "baseClientLibraryHash",
    "ecosystemModuleHash",
    "ecosystemModuleUrl",
  ]);
  if (row.revision !== 1) throw new TypeError("ecosystem candidate revision must be 1");
  const specifiers = denseArray(row.sortedRequestedSpecifiers, "requested specifiers").map((item) =>
    requireText(item, "requested specifier", { nonempty: true }),
  );
  const sorted = [...specifiers].sort(compareText);
  if (
    specifiers.some((item, i) => item !== sorted[i]) ||
    new Set(specifiers).size !== specifiers.length
  )
    throw new TypeError("requested specifiers must be sorted and unique");
  return Object.freeze({
    revision: 1,
    ecosystemCandidateDigest: requireCanonicalId(
      "b3:",
      row.ecosystemCandidateDigest,
      "ecosystemCandidateDigest",
    ),
    installedGraphIdentity: requireCanonicalId(
      "b3:",
      row.installedGraphIdentity,
      "installedGraphIdentity",
    ),
    sortedRequestedSpecifiers: Object.freeze(specifiers),
    baseClientLibraryHash: requireCanonicalId(
      "b3:",
      row.baseClientLibraryHash,
      "baseClientLibraryHash",
    ),
    ecosystemModuleHash: requireCanonicalId("b3:", row.ecosystemModuleHash, "ecosystemModuleHash"),
    ecosystemModuleUrl: requireText(row.ecosystemModuleUrl, "ecosystemModuleUrl", {
      nonempty: true,
    }),
  });
}
export function encodeEcosystemCandidateIdentityV1(value: unknown): Uint8Array {
  const row = ecosystem(value);
  return concatBytes([
    lengthPrefixedText("ecosystem-candidate-identity-v1"),
    uvarint(1),
    lengthPrefixedText(row.ecosystemCandidateDigest),
    lengthPrefixedText(row.installedGraphIdentity),
    uvarint(row.sortedRequestedSpecifiers.length),
    ...row.sortedRequestedSpecifiers.map(lengthPrefixedText),
    lengthPrefixedText(row.baseClientLibraryHash),
    lengthPrefixedText(row.ecosystemModuleHash),
    lengthPrefixedText(row.ecosystemModuleUrl),
  ]);
}
export function decodeEcosystemCandidateIdentityV1(
  bytes: Uint8Array,
): EcosystemCandidateIdentityV1 {
  const r = new CanonicalReader(bytes, "ecosystem candidate");
  if (
    r.readText("domain") !== "ecosystem-candidate-identity-v1" ||
    r.readUvarint("revision", 1) !== 1
  )
    throw new TypeError("invalid ecosystem candidate domain");
  const ecosystemCandidateDigest = r.readText("ecosystemCandidateDigest");
  const installedGraphIdentity = r.readText("installedGraphIdentity");
  const sortedRequestedSpecifiers = Array.from(
    { length: r.readUvarint("specifierCount") },
    (_, i) => r.readText(`specifier.${i}`),
  );
  const value = ecosystem({
    revision: 1,
    ecosystemCandidateDigest,
    installedGraphIdentity,
    sortedRequestedSpecifiers,
    baseClientLibraryHash: r.readText("baseClientLibraryHash"),
    ecosystemModuleHash: r.readText("ecosystemModuleHash"),
    ecosystemModuleUrl: r.readText("ecosystemModuleUrl"),
  });
  r.finish();
  exactIdRecord(bytes, () => encodeEcosystemCandidateIdentityV1(value));
  return value;
}

function endpoint(value: unknown): AcceptedOccurrenceEndpointV2 {
  const row = exactRecord(value, "accepted endpoint", ["head", "acceptedRevisionId"]);
  return Object.freeze({
    head: decodeHead(encodeFinalProjectHeadRefV2(row.head)),
    acceptedRevisionId: requireCanonicalId(
      "apr2_b3:",
      row.acceptedRevisionId,
      "acceptedRevisionId",
    ),
  });
}
function encodeEndpoint(value: unknown): Uint8Array {
  const row = endpoint(value);
  return concatBytes([
    lengthPrefixedBytes(encodeFinalProjectHeadRefV2(row.head)),
    lengthPrefixedText(row.acceptedRevisionId),
  ]);
}
function decodeEndpoint(bytes: Uint8Array): AcceptedOccurrenceEndpointV2 {
  const r = new CanonicalReader(bytes, "accepted endpoint");
  const value = endpoint({
    head: decodeHead(r.readBytes("head")),
    acceptedRevisionId: r.readText("acceptedRevisionId"),
  });
  r.finish();
  return value;
}

const OCCURRENCE_REQUEST_DOMAIN = "prospective-accepted-occurrence-request-v3";
function encodeAssetRefs(assets: readonly ProjectAssetRefV1[]): Uint8Array {
  return concatBytes([
    uvarint(assets.length),
    ...assets.map((asset) =>
      lengthPrefixedBytes(concatBytes([lengthPrefixedText(asset.path), encodeAssetRef(asset)])),
    ),
  ]);
}
function decodeAssetRefs(bytes: Uint8Array): readonly unknown[] {
  const r = new CanonicalReader(bytes, "opening assets");
  const assets = Array.from({ length: r.readUvarint("assetCount") }, (_, i) => {
    const row = new CanonicalReader(r.readBytes(`asset.${i}`), "opening asset");
    const value = { path: row.readText("path"), ...decodeAssetRef(row, "asset") };
    row.finish();
    return value;
  });
  r.finish();
  return assets;
}
/**
 * An opening's assets as references, sorted by path and within the project limits. From the
 * complete assets (`{ revision: 1, assets: [{ path, bytes }] }`) each is hashed into its reference
 * and kept in `added`; a decoded request gives the references themselves.
 */
function openingAssetRefs(
  value: unknown,
  added: Map<string, SavedProjectAssetV1>,
): readonly ProjectAssetRefV1[] {
  const fromBytes = (complete: unknown): ProjectAssetRefV1[] => {
    const row = exactRecord(complete, "opening assets", ["revision", "assets"]);
    if (row.revision !== 1) throw new TypeError("complete project assets revision must be 1");
    return denseArray(row.assets, "opening assets")
      .map((item) => {
        const asset = exactByteRecord(item, "opening asset", ["path", "bytes"]);
        // The asset shares the input record's bytes: hashed once, not copied again.
        const saved = sharedSavedProjectAssetV1(
          requireText(asset.path, "opening asset path"),
          item as { readonly bytes: Uint8Array },
        );
        added.set(saved.path, saved);
        return Object.freeze({
          path: saved.path,
          contentId: saved.contentId,
          byteLength: saved.byteLength,
          mimeType: saved.mimeType,
        });
      })
      .sort((left, right) => compareText(left.path, right.path));
  };
  const refs = Array.isArray(value) ? value.map((item) => assetRef(item)) : fromBytes(value);
  let total = 0;
  for (let i = 0; i < refs.length; i += 1) {
    if (i > 0 && compareText(refs[i - 1]!.path, refs[i]!.path) >= 0)
      throw new TypeError("opening assets must be sorted and unique");
    total += refs[i]!.byteLength;
  }
  if (refs.length > PROJECT_ASSET_LIMITS_V2.count || total > PROJECT_ASSET_LIMITS_V2.bytes)
    throw new RangeError("project assets exceed the selected limit");
  return Object.freeze(refs);
}
/** Assets are references (`encodeAssetRef`): the request records no asset bytes. */
function occurrenceRequestPayload(value: ProspectiveAcceptedOccurrenceRequestV2): Uint8Array {
  if (value.kind === "opening") {
    const row = exactRecord(value, "opening occurrence request", [
      "revision",
      "kind",
      "requestId",
      "source",
      "assets",
      "normalizedProjectRevisionId",
      "headProjectId",
    ]);
    if (row.revision !== 2 || row.kind !== "opening")
      throw new TypeError("invalid opening occurrence request");
    const normalized = requireCanonicalId(
      "npr2_b3:",
      row.normalizedProjectRevisionId,
      "normalizedProjectRevisionId",
    );
    if (row.headProjectId !== normalized)
      throw new TypeError("head project must equal normalized project");
    return concatBytes([
      uvarint(2),
      uvarint(0),
      lengthPrefixedBytes(encodeCompleteCanonicalProjectSource(row.source as never)),
      lengthPrefixedBytes(encodeAssetRefs(row.assets as readonly ProjectAssetRefV1[])),
      lengthPrefixedText(normalized),
      lengthPrefixedText(normalized),
    ]);
  }
  const row = exactRecord(value, "successor occurrence request", [
    "revision",
    "kind",
    "requestId",
    "from",
    "sourceDelta",
    "assetDelta",
    "normalizedProjectRevisionId",
    "headProjectId",
  ]);
  if (row.revision !== 2 || row.kind !== "successor")
    throw new TypeError("invalid successor occurrence request");
  const normalized = requireCanonicalId(
    "npr2_b3:",
    row.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  if (row.headProjectId !== normalized)
    throw new TypeError("head project must equal normalized project");
  return concatBytes([
    uvarint(2),
    uvarint(1),
    lengthPrefixedBytes(encodeEndpoint(row.from)),
    lengthPrefixedBytes(encodeCanonicalProjectSourceDelta(row.sourceDelta as never)),
    lengthPrefixedBytes(encodeCanonicalProjectAssetDeltaV1(row.assetDelta)),
    lengthPrefixedText(normalized),
    lengthPrefixedText(normalized),
  ]);
}
/**
 * A request as callers build it: an opening's assets are its complete assets (with bytes) or
 * references, and a successor's asset delta names each new or changed asset by its bytes or a
 * reference ({@link canonicalProjectAssetDeltaV1}).
 */
export type ProspectiveAcceptedOccurrenceRequestInputV2 =
  | (Omit<
      Extract<ProspectiveAcceptedOccurrenceRequestV2, { readonly kind: "opening" }>,
      "requestId" | "assets"
    > & {
      readonly assets: CompleteCanonicalProjectAssetsV1 | readonly ProjectAssetRefV1[];
    })
  | (Omit<
      Extract<ProspectiveAcceptedOccurrenceRequestV2, { readonly kind: "successor" }>,
      "requestId" | "assetDelta"
    > & {
      readonly assetDelta:
        | CanonicalProjectAssetDeltaV1
        | (Omit<CanonicalProjectAssetDeltaV1, "mutations"> & {
            readonly mutations: readonly {
              readonly path: string;
              readonly before: Omit<ProjectAssetRefV1, "path"> | null;
              readonly after:
                | Omit<ProjectAssetRefV1, "path">
                | { readonly bytes: Uint8Array }
                | null;
            }[];
          });
    });
/**
 * The canonical request. Assets given by their bytes are recorded by reference and kept for
 * history to write once, as `asset` objects ({@link addedProjectAssetsV1}).
 */
export function prospectiveAcceptedOccurrenceRequestV2(
  input: ProspectiveAcceptedOccurrenceRequestInputV2,
): ProspectiveAcceptedOccurrenceRequestV2 {
  if (owned(OWNED_OCCURRENCE_REQUESTS_V2, input))
    return input as unknown as ProspectiveAcceptedOccurrenceRequestV2;
  exactRecord(
    input,
    "occurrence request",
    [
      "revision",
      "kind",
      ...(input.kind === "opening" ? ["source", "assets"] : ["from", "sourceDelta", "assetDelta"]),
      "normalizedProjectRevisionId",
      "headProjectId",
    ],
    ["requestId"],
  );
  const normalized = requireCanonicalId(
    "npr2_b3:",
    input.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  const added = new Map<string, SavedProjectAssetV1>();
  let draft: ProspectiveAcceptedOccurrenceRequestV2;
  if (input.kind === "opening") {
    draft = {
      revision: 2,
      kind: "opening",
      requestId: "paor2_b3:",
      source: decodeCompleteCanonicalProjectSource(
        encodeCompleteCanonicalProjectSource(input.source),
      ),
      assets: openingAssetRefs(input.assets, added),
      normalizedProjectRevisionId: normalized,
      headProjectId: input.headProjectId,
    };
  } else {
    const assetDelta = canonicalProjectAssetDeltaV1(input.assetDelta);
    for (const [path, saved] of ADDED_ASSETS.get(assetDelta) ?? []) added.set(path, saved);
    draft = {
      revision: 2,
      kind: "successor",
      requestId: "paor2_b3:",
      from: endpoint(input.from),
      sourceDelta: admitCanonicalProjectSourceDelta(input.sourceDelta),
      assetDelta,
      normalizedProjectRevisionId: normalized,
      headProjectId: input.headProjectId,
    };
  }
  const requestId = recordId(
    "paor2_b3:",
    OCCURRENCE_REQUEST_DOMAIN,
    occurrenceRequestPayload(draft),
  );
  const request = remember(OWNED_OCCURRENCE_REQUESTS_V2, Object.freeze({ ...draft, requestId }));
  if (added.size > 0) ADDED_ASSETS.set(request, added);
  return request;
}
/** Issued requests keep identity; foreign copies must reproduce their recorded id. */
function canonicalOccurrenceRequest(
  value: ProspectiveAcceptedOccurrenceRequestV2,
): ProspectiveAcceptedOccurrenceRequestV2 {
  const canonical = prospectiveAcceptedOccurrenceRequestV2(value);
  if (canonical.requestId !== value.requestId)
    throw new TypeError("occurrence request id mismatch");
  return canonical;
}
export function encodeProspectiveAcceptedOccurrenceRequestV2(
  value: ProspectiveAcceptedOccurrenceRequestV2,
): Uint8Array {
  const canonical = canonicalOccurrenceRequest(value);
  return cachedBytes(OWNED_OCCURRENCE_REQUEST_BYTES_V2, canonical, () =>
    concatBytes([
      lengthPrefixedText(canonical.requestId),
      lengthPrefixedText(OCCURRENCE_REQUEST_DOMAIN),
      occurrenceRequestPayload(canonical),
    ]),
  );
}
export function decodeProspectiveAcceptedOccurrenceRequestV2(
  bytes: Uint8Array,
): ProspectiveAcceptedOccurrenceRequestV2 {
  const r = new CanonicalReader(bytes, "occurrence request");
  const recorded = r.readText("requestId");
  if (r.readText("domain") !== OCCURRENCE_REQUEST_DOMAIN || r.readUvarint("revision", 2) !== 2)
    throw new TypeError("invalid occurrence request domain");
  const tag = r.readUvarint("kind", 1);
  let draft: ProspectiveAcceptedOccurrenceRequestInputV2;
  if (tag === 0)
    draft = {
      revision: 2,
      kind: "opening",
      source: decodeCompleteCanonicalProjectSource(r.readBytes("source")),
      assets: decodeAssetRefs(r.readBytes("assets")) as readonly ProjectAssetRefV1[],
      normalizedProjectRevisionId: r.readText("normalizedProjectRevisionId") as `npr2_b3:${string}`,
      headProjectId: r.readText("headProjectId") as `npr2_b3:${string}`,
    };
  else
    draft = {
      revision: 2,
      kind: "successor",
      from: decodeEndpoint(r.readBytes("from")),
      sourceDelta: decodeCanonicalProjectSourceDelta(r.readBytes("sourceDelta")),
      assetDelta: decodeCanonicalProjectAssetDeltaV1(r.readBytes("assetDelta")),
      normalizedProjectRevisionId: r.readText("normalizedProjectRevisionId") as `npr2_b3:${string}`,
      headProjectId: r.readText("headProjectId") as `npr2_b3:${string}`,
    };
  r.finish();
  const result = prospectiveAcceptedOccurrenceRequestV2(draft);
  if (result.requestId !== recorded) throw new TypeError("occurrence request id mismatch");
  exactIdRecord(bytes, () => encodeProspectiveAcceptedOccurrenceRequestV2(result));
  return result;
}

function style(value: unknown): PreparedStyleBindingV1 {
  const row = exactRecord(value, "prepared style", [
    "epochId",
    "acceptedAccumulatorId",
    "candidateAdditions",
    "accumulatorReset",
    "prospectiveAccumulatorId",
    "styledProjectId",
    "evidenceId",
    "compileInputId",
    "artifactId",
    "emittedAssetManifestId",
    "safetyCertificateId",
    "acceptedStyleStateId",
  ]);
  if (!RESET_KINDS.includes(row.accumulatorReset as never))
    throw new TypeError("invalid style reset kind");
  const additions = denseArray(row.candidateAdditions, "candidate additions").map((item) =>
    requireText(item, "candidate", { nonempty: true }),
  );
  const sorted = [...additions].sort(compareText);
  if (
    additions.some((item, i) => item !== sorted[i]) ||
    new Set(additions).size !== additions.length
  )
    throw new TypeError("candidate additions must be sorted and unique");
  const acceptedAccumulatorId =
    row.acceptedAccumulatorId === null
      ? null
      : requireCanonicalId("sca1_b3:", row.acceptedAccumulatorId, "acceptedAccumulatorId");
  if ((row.accumulatorReset === "opening") !== (acceptedAccumulatorId === null))
    throw new TypeError("only opening has no accepted accumulator");
  return Object.freeze({
    epochId: requireCanonicalId("sae1_b3:", row.epochId, "epochId"),
    acceptedAccumulatorId,
    candidateAdditions: Object.freeze(additions),
    accumulatorReset: row.accumulatorReset as PreparedStyleBindingV1["accumulatorReset"],
    prospectiveAccumulatorId: requireCanonicalId(
      "sca1_b3:",
      row.prospectiveAccumulatorId,
      "prospectiveAccumulatorId",
    ),
    styledProjectId: requireCanonicalId("sp3_b3:", row.styledProjectId, "styledProjectId"),
    evidenceId: requireCanonicalId("se2_b3:", row.evidenceId, "evidenceId"),
    compileInputId: requireCanonicalId("sci2_b3:", row.compileInputId, "compileInputId"),
    artifactId: requireCanonicalId("b3:", row.artifactId, "artifactId"),
    emittedAssetManifestId: requireCanonicalId(
      "b3:",
      row.emittedAssetManifestId,
      "emittedAssetManifestId",
    ),
    safetyCertificateId: requireCanonicalId("b3:", row.safetyCertificateId, "safetyCertificateId"),
    acceptedStyleStateId: requireCanonicalId(
      "ass1_b3:",
      row.acceptedStyleStateId,
      "acceptedStyleStateId",
    ),
  });
}
function encodeStyle(value: unknown): Uint8Array {
  const row = style(value);
  return concatBytes([
    lengthPrefixedText(row.epochId),
    row.acceptedAccumulatorId === null
      ? uvarint(0)
      : concatBytes([uvarint(1), lengthPrefixedText(row.acceptedAccumulatorId)]),
    uvarint(row.candidateAdditions.length),
    ...row.candidateAdditions.map(lengthPrefixedText),
    uvarint(RESET_KINDS.indexOf(row.accumulatorReset)),
    lengthPrefixedText(row.prospectiveAccumulatorId),
    lengthPrefixedText(row.styledProjectId),
    lengthPrefixedText(row.evidenceId),
    lengthPrefixedText(row.compileInputId),
    lengthPrefixedText(row.artifactId),
    lengthPrefixedText(row.emittedAssetManifestId),
    lengthPrefixedText(row.safetyCertificateId),
    lengthPrefixedText(row.acceptedStyleStateId),
  ]);
}
function decodeStyle(bytes: Uint8Array): PreparedStyleBindingV1 {
  const r = new CanonicalReader(bytes, "prepared style");
  const epochId = r.readText("epochId");
  const acceptedAccumulatorId =
    r.readUvarint("accepted.presence", 1) === 0 ? null : r.readText("acceptedAccumulatorId");
  const candidateAdditions = Array.from({ length: r.readUvarint("candidateCount") }, (_, i) =>
    r.readText(`candidate.${i}`),
  );
  const accumulatorReset = RESET_KINDS[r.readUvarint("reset", RESET_KINDS.length - 1)];
  if (accumulatorReset === undefined) throw new TypeError("invalid reset tag");
  const value = style({
    epochId,
    acceptedAccumulatorId,
    candidateAdditions,
    accumulatorReset,
    prospectiveAccumulatorId: r.readText("prospectiveAccumulatorId"),
    styledProjectId: r.readText("styledProjectId"),
    evidenceId: r.readText("evidenceId"),
    compileInputId: r.readText("compileInputId"),
    artifactId: r.readText("artifactId"),
    emittedAssetManifestId: r.readText("emittedAssetManifestId"),
    safetyCertificateId: r.readText("safetyCertificateId"),
    acceptedStyleStateId: r.readText("acceptedStyleStateId"),
  });
  r.finish();
  return value;
}

function preparedPayload(value: PreparedRevisionV3): Uint8Array {
  const row = exactRecord(
    value,
    "prepared revision",
    [
      "revision",
      "preparedId",
      "admissionConfiguration",
      "derivationContextId",
      "input",
      "occurrenceRequest",
      "normalizedProject",
      "derivedManifest",
      "correspondence",
      "semanticFacts",
    ],
    ["ecosystem", "style"],
  );
  if (row.revision !== 3) throw new TypeError("prepared revision must be revision 3");
  const input = exactRecord(
    row.input,
    "prepared input",
    (row.input as { kind?: unknown }).kind === "opening"
      ? ["kind"]
      : (row.input as { kind?: unknown }).kind === "project-change"
        ? ["kind", "changeKind", "changeId"]
        : ["kind", "candidateKeyId", "evidenceId"],
  );
  let inputBytes: Uint8Array;
  if (input.kind === "opening") inputBytes = uvarint(0);
  else if (input.kind === "project-change") {
    if (!INPUT_KINDS.includes(input.changeKind as never))
      throw new TypeError("invalid project change kind");
    inputBytes = concatBytes([
      uvarint(1),
      lengthPrefixedText(input.changeKind as string),
      lengthPrefixedText(requireCanonicalId("b3:", input.changeId, "changeId")),
    ]);
  } else if (input.kind === "native-reconciliation")
    inputBytes = concatBytes([
      uvarint(2),
      lengthPrefixedText(requireCanonicalId("b3:", input.candidateKeyId, "candidateKeyId")),
      lengthPrefixedText(requireCanonicalId("b3:", input.evidenceId, "evidenceId")),
    ]);
  else throw new TypeError("invalid prepared input kind");
  const occurrence = canonicalOccurrenceRequest(
    row.occurrenceRequest as ProspectiveAcceptedOccurrenceRequestV2,
  );
  const normalized = normalizedRef(row.normalizedProject);
  const derived = derivedRef(row.derivedManifest);
  if (
    normalized.normalizedProjectRevisionId !== occurrence.normalizedProjectRevisionId ||
    derived.normalizedProjectRevisionId !== normalized.normalizedProjectRevisionId ||
    derived.root !== normalized.root ||
    derived.leafCount !== normalized.leafCount
  )
    throw new TypeError("prepared normalized cross-reference mismatch");
  const correspondence = exactRecord(
    row.correspondence,
    "correspondence",
    (row.correspondence as { kind?: unknown }).kind === "opening"
      ? ["kind"]
      : ["kind", "correspondenceId"],
  );
  if ((occurrence.kind === "opening") !== (correspondence.kind === "opening"))
    throw new TypeError("prepared correspondence arm mismatch");
  const correspondenceBytes =
    correspondence.kind === "opening"
      ? uvarint(0)
      : concatBytes([
          uvarint(1),
          lengthPrefixedText(
            requireCanonicalId("pci1_b3:", correspondence.correspondenceId, "correspondenceId"),
          ),
        ]);
  const facts = exactRecord(row.semanticFacts, "semantic facts", SEMANTIC_FACT_KEYS);
  const factBytes = SEMANTIC_FACT_KEYS.map((key) =>
    lengthPrefixedText(requireCanonicalId("b3:", facts[key], key)),
  );
  return concatBytes([
    uvarint(3),
    lengthPrefixedBytes(encodeAdmissionConfigurationV1(row.admissionConfiguration)),
    lengthPrefixedText(
      requireCanonicalId("dc1_b3:", row.derivationContextId, "derivationContextId"),
    ),
    lengthPrefixedBytes(inputBytes),
    lengthPrefixedBytes(encodeProspectiveAcceptedOccurrenceRequestV2(occurrence)),
    lengthPrefixedBytes(encodeNormalizedRef(normalized)),
    lengthPrefixedBytes(encodeDerivedRef(derived)),
    lengthPrefixedBytes(correspondenceBytes),
    row.ecosystem === undefined
      ? uvarint(0)
      : concatBytes([
          uvarint(1),
          lengthPrefixedBytes(encodeEcosystemCandidateIdentityV1(row.ecosystem)),
        ]),
    row.style === undefined
      ? uvarint(0)
      : concatBytes([uvarint(1), lengthPrefixedBytes(encodeStyle(row.style))]),
    ...factBytes,
  ]);
}
export function preparedRevisionV3(
  input: Omit<PreparedRevisionV3, "preparedId">,
): PreparedRevisionV3 {
  if (owned(OWNED_PREPARED_REVISIONS_V3, input)) return input as PreparedRevisionV3;
  const draft = { ...input, preparedId: "prep3_b3:" } as PreparedRevisionV3;
  const preparedId = recordId("prep3_b3:", "prepared-revision-v6", preparedPayload(draft));
  const inputValue =
    input.input.kind === "opening"
      ? Object.freeze({ kind: "opening" as const })
      : input.input.kind === "project-change"
        ? Object.freeze({
            kind: "project-change" as const,
            changeKind: input.input.changeKind,
            changeId: requireCanonicalId("b3:", input.input.changeId, "changeId"),
          })
        : Object.freeze({
            kind: "native-reconciliation" as const,
            candidateKeyId: requireCanonicalId("b3:", input.input.candidateKeyId, "candidateKeyId"),
            evidenceId: requireCanonicalId("b3:", input.input.evidenceId, "evidenceId"),
          });
  const occurrenceRequest = canonicalOccurrenceRequest(input.occurrenceRequest);
  const normalizedProject = normalizedRef(input.normalizedProject);
  const derivedManifest = derivedRef(input.derivedManifest);
  const correspondence =
    input.correspondence.kind === "opening"
      ? Object.freeze({ kind: "opening" as const })
      : Object.freeze({
          kind: "successor" as const,
          correspondenceId: requireCanonicalId(
            "pci1_b3:",
            input.correspondence.correspondenceId,
            "correspondenceId",
          ),
        });
  const semanticFacts = Object.freeze(
    Object.fromEntries(
      SEMANTIC_FACT_KEYS.map((key) => [
        key,
        requireCanonicalId("b3:", input.semanticFacts[key], key),
      ]),
    ),
  ) as PreparedRevisionV3["semanticFacts"];
  return remember(
    OWNED_PREPARED_REVISIONS_V3,
    Object.freeze({
      revision: 3,
      preparedId,
      admissionConfiguration: canonicalAdmissionConfigurationV1(input.admissionConfiguration),
      derivationContextId: requireCanonicalId(
        "dc1_b3:",
        input.derivationContextId,
        "derivationContextId",
      ),
      input: inputValue,
      occurrenceRequest,
      normalizedProject,
      derivedManifest,
      correspondence,
      ...(input.ecosystem === undefined ? {} : { ecosystem: ecosystem(input.ecosystem) }),
      ...(input.style === undefined ? {} : { style: style(input.style) }),
      semanticFacts,
    }),
  );
}
export function encodePreparedRevisionV3(value: PreparedRevisionV3): Uint8Array {
  return new Uint8Array(preparedRevisionEncoding(value));
}
/** The encoded length of a prepared revision, read from its cached encoding without a copy. */
export function preparedRevisionByteLengthV3(value: PreparedRevisionV3): number {
  return preparedRevisionEncoding(value).byteLength;
}
function preparedRevisionEncoding(value: PreparedRevisionV3): Uint8Array {
  if (owned(OWNED_PREPARED_REVISIONS_V3, value))
    return cachedEncoding(OWNED_PREPARED_REVISION_BYTES_V3, value, () =>
      concatBytes([
        lengthPrefixedText(value.preparedId),
        lengthPrefixedText("prepared-revision-v6"),
        preparedPayload(value),
      ]),
    );
  const row = exactRecord(
    value,
    "prepared revision",
    [
      "revision",
      "preparedId",
      "admissionConfiguration",
      "derivationContextId",
      "input",
      "occurrenceRequest",
      "normalizedProject",
      "derivedManifest",
      "correspondence",
      "semanticFacts",
    ],
    ["ecosystem", "style"],
  );
  const canonical = preparedRevisionV3(row as unknown as Omit<PreparedRevisionV3, "preparedId">);
  if (canonical.preparedId !== value.preparedId)
    throw new TypeError("prepared revision id mismatch");
  return cachedEncoding(OWNED_PREPARED_REVISION_BYTES_V3, canonical, () =>
    concatBytes([
      lengthPrefixedText(canonical.preparedId),
      lengthPrefixedText("prepared-revision-v6"),
      preparedPayload(canonical),
    ]),
  );
}
export function decodePreparedRevisionV3(bytes: Uint8Array): PreparedRevisionV3 {
  const r = new CanonicalReader(bytes, "prepared revision");
  const recorded = r.readText("preparedId");
  if (r.readText("domain") !== "prepared-revision-v6" || r.readUvarint("revision", 3) !== 3)
    throw new TypeError("invalid prepared revision domain");
  const admissionConfiguration = decodeAdmissionConfigurationV1(
    r.readBytes("admissionConfiguration"),
  );
  const derivationContextId = r.readText("derivationContextId");
  const inputReader = new CanonicalReader(r.readBytes("input"), "prepared input");
  const inputTag = inputReader.readUvarint("kind", 2);
  const input =
    inputTag === 0
      ? { kind: "opening" as const }
      : inputTag === 1
        ? {
            kind: "project-change" as const,
            changeKind: inputReader.readText("changeKind") as (typeof INPUT_KINDS)[number],
            changeId: inputReader.readText("changeId") as `b3:${string}`,
          }
        : {
            kind: "native-reconciliation" as const,
            candidateKeyId: inputReader.readText("candidateKeyId") as `b3:${string}`,
            evidenceId: inputReader.readText("evidenceId") as `b3:${string}`,
          };
  inputReader.finish();
  const occurrenceRequest = decodeProspectiveAcceptedOccurrenceRequestV2(
    r.readBytes("occurrenceRequest"),
  );
  const normalizedProject = decodeNormalizedRef(r.readBytes("normalizedProject"));
  const derivedManifest = decodeDerivedRef(r.readBytes("derivedManifest"));
  const correspondenceReader = new CanonicalReader(r.readBytes("correspondence"), "correspondence");
  const correspondenceTag = correspondenceReader.readUvarint("kind", 1);
  const correspondence =
    correspondenceTag === 0
      ? { kind: "opening" as const }
      : {
          kind: "successor" as const,
          correspondenceId: correspondenceReader.readText(
            "correspondenceId",
          ) as `pci1_b3:${string}`,
        };
  correspondenceReader.finish();
  const ecosystemValue = readOptional(r, "ecosystem", () =>
    decodeEcosystemCandidateIdentityV1(r.readBytes("ecosystem.value")),
  );
  const styleValue = readOptional(r, "style", () => decodeStyle(r.readBytes("style.value")));
  const semanticFacts = Object.fromEntries(
    SEMANTIC_FACT_KEYS.map((key) => [key, r.readText(key)]),
  ) as PreparedRevisionV3["semanticFacts"];
  r.finish();
  const result = preparedRevisionV3({
    revision: 3,
    admissionConfiguration,
    derivationContextId: derivationContextId as `dc1_b3:${string}`,
    input,
    occurrenceRequest,
    normalizedProject,
    derivedManifest,
    correspondence,
    ...(ecosystemValue === undefined ? {} : { ecosystem: ecosystemValue }),
    ...(styleValue === undefined ? {} : { style: styleValue }),
    semanticFacts,
  });
  if (result.preparedId !== recorded) throw new TypeError("prepared revision id mismatch");
  exactIdRecord(bytes, () => encodePreparedRevisionV3(result));
  return result;
}

export function canonicalAssessmentDiagnosticV1(value: unknown): CanonicalAssessmentDiagnosticV1 {
  const row = exactRecord(value, "assessment diagnostic", ["code", "fault", "repairId", "params"]);
  if (row.fault !== "user" && row.fault !== "system")
    throw new TypeError("invalid diagnostic fault");
  const params = denseArray(row.params, "diagnostic params").map((item) => {
    const param = exactRecord(item, "diagnostic param", ["key", "value"]);
    return Object.freeze({
      key: requireText(param.key, "key", { nonempty: true }),
      value: requireText(param.value, "value"),
    });
  });
  const sorted = [...params].sort((a, b) => compareText(a.key, b.key));
  if (
    params.some((item, i) => item.key !== sorted[i]!.key) ||
    new Set(params.map((item) => item.key)).size !== params.length
  )
    throw new TypeError("diagnostic params must be sorted and unique");
  return Object.freeze({
    code: requireText(row.code, "code", { nonempty: true }),
    fault: row.fault,
    repairId: requireText(row.repairId, "repairId", { nonempty: true }),
    params: Object.freeze(params),
  });
}
export function encodeCanonicalAssessmentDiagnosticV1(value: unknown): Uint8Array {
  const row = canonicalAssessmentDiagnosticV1(value);
  return concatBytes([
    lengthPrefixedText(row.code),
    uvarint(row.fault === "user" ? 0 : 1),
    lengthPrefixedText(row.repairId),
    uvarint(row.params.length),
    ...row.params.flatMap((item) => [lengthPrefixedText(item.key), lengthPrefixedText(item.value)]),
  ]);
}
const diagnostic = canonicalAssessmentDiagnosticV1;
const encodeDiagnostic = encodeCanonicalAssessmentDiagnosticV1;
function decodeDiagnostic(bytes: Uint8Array): CanonicalAssessmentDiagnosticV1 {
  const r = new CanonicalReader(bytes, "assessment diagnostic");
  const code = r.readText("code");
  const faultTag = r.readUvarint("fault", 1);
  const repairId = r.readText("repairId");
  const params = Array.from({ length: r.readUvarint("paramCount") }, (_, i) => ({
    key: r.readText(`param.${i}.key`),
    value: r.readText(`param.${i}.value`),
  }));
  r.finish();
  const value = diagnostic({ code, fault: faultTag === 0 ? "user" : "system", repairId, params });
  exactIdRecord(bytes, () => encodeDiagnostic(value));
  return value;
}
/** Occurrence projections `occurrence` built: deeply frozen, so their accepted revision id stays bound. */
const OWNED_OCCURRENCE_PROJECTIONS_V2 = new WeakSet<object>();
function occurrence(value: unknown): ProspectiveAcceptedOccurrenceProjectionV2 {
  if (owned(OWNED_OCCURRENCE_PROJECTIONS_V2, value))
    return value as ProspectiveAcceptedOccurrenceProjectionV2;
  const row = exactRecord(
    value,
    "occurrence projection",
    (value as { kind?: unknown }).kind === "opening"
      ? [
          "revision",
          "kind",
          "requestId",
          "head",
          "acceptedRevisionId",
          "sourceManifestId",
          "projectAssetManifestId",
          "normalizedProjectRevisionId",
          "headProjectId",
          "from",
        ]
      : [
          "revision",
          "kind",
          "requestId",
          "head",
          "acceptedRevisionId",
          "sourceManifestId",
          "projectAssetManifestId",
          "normalizedProjectRevisionId",
          "headProjectId",
          "from",
        ],
  );
  if (row.revision !== 2 || (row.kind !== "opening" && row.kind !== "successor"))
    throw new TypeError("invalid occurrence projection");
  const normalized = requireCanonicalId(
    "npr2_b3:",
    row.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  const head = decodeHead(encodeFinalProjectHeadRefV2(row.head));
  if (head.projectId !== normalized || row.headProjectId !== normalized)
    throw new TypeError("occurrence head project mismatch");
  const common = {
    revision: 2 as const,
    requestId: requireCanonicalId("paor2_b3:", row.requestId, "requestId"),
    head,
    acceptedRevisionId: requireCanonicalId(
      "apr2_b3:",
      row.acceptedRevisionId,
      "acceptedRevisionId",
    ),
    sourceManifestId: requireCanonicalId("sm1_b3:", row.sourceManifestId, "sourceManifestId"),
    projectAssetManifestId: requireCanonicalId(
      "pam1_b3:",
      row.projectAssetManifestId,
      "projectAssetManifestId",
    ),
    normalizedProjectRevisionId: normalized,
    headProjectId: normalized,
  };
  if (acceptedProjectRevisionIdV2(common) !== common.acceptedRevisionId)
    throw new TypeError("occurrence accepted revision mismatch");
  return remember(
    OWNED_OCCURRENCE_PROJECTIONS_V2,
    row.kind === "opening"
      ? Object.freeze({
          ...common,
          kind: "opening" as const,
          from:
            row.from === null
              ? null
              : (() => {
                  throw new TypeError("opening from must be null");
                })(),
        })
      : Object.freeze({ ...common, kind: "successor" as const, from: endpoint(row.from) }),
  );
}
function encodeOccurrence(value: unknown): Uint8Array {
  const row = occurrence(value);
  return concatBytes([
    uvarint(2),
    uvarint(row.kind === "opening" ? 0 : 1),
    lengthPrefixedText(row.requestId),
    lengthPrefixedBytes(encodeFinalProjectHeadRefV2(row.head)),
    lengthPrefixedText(row.acceptedRevisionId),
    lengthPrefixedText(row.sourceManifestId),
    lengthPrefixedText(row.projectAssetManifestId),
    lengthPrefixedText(row.normalizedProjectRevisionId),
    lengthPrefixedText(row.headProjectId),
    row.kind === "opening"
      ? uvarint(0)
      : concatBytes([uvarint(1), lengthPrefixedBytes(encodeEndpoint(row.from))]),
  ]);
}
function decodeOccurrence(bytes: Uint8Array): ProspectiveAcceptedOccurrenceProjectionV2 {
  const r = new CanonicalReader(bytes, "occurrence projection");
  if (r.readUvarint("revision", 2) !== 2)
    throw new TypeError("invalid occurrence projection revision");
  const tag = r.readUvarint("kind", 1);
  const common = {
    revision: 2 as const,
    requestId: r.readText("requestId"),
    head: decodeHead(r.readBytes("head")),
    acceptedRevisionId: r.readText("acceptedRevisionId"),
    sourceManifestId: r.readText("sourceManifestId"),
    projectAssetManifestId: r.readText("projectAssetManifestId"),
    normalizedProjectRevisionId: r.readText("normalizedProjectRevisionId"),
    headProjectId: r.readText("headProjectId"),
  };
  const fromTag = r.readUvarint("from.presence", 1);
  const value =
    tag === 0
      ? occurrence({
          ...common,
          kind: "opening",
          from:
            fromTag === 0
              ? null
              : (() => {
                  throw new TypeError("opening cannot have predecessor");
                })(),
        })
      : occurrence({
          ...common,
          kind: "successor",
          from:
            fromTag === 1
              ? decodeEndpoint(r.readBytes("from"))
              : (() => {
                  throw new TypeError("successor requires predecessor");
                })(),
        });
  r.finish();
  exactIdRecord(bytes, () => encodeOccurrence(value));
  return value;
}
function assessmentPayload(value: AdmissionAssessmentV2): Uint8Array {
  const required = [
    "revision",
    "assessmentId",
    "preparedId",
    "occurrence",
    "policy",
    "outcome",
    "diagnostics",
  ];
  const optionalRequired = value.outcome === "confirmation-required" ? ["reasons"] : [];
  const row = exactRecord(value, "admission assessment", [...required, ...optionalRequired]);
  if (row.revision !== 2) throw new TypeError("assessment revision must be 2");
  const projection = occurrence(row.occurrence);
  const diagnostics = denseArray(row.diagnostics, "diagnostics").map(diagnostic);
  const diagnosticBytes = diagnostics.map(encodeDiagnostic);
  const sortedDiagnostics = [...diagnosticBytes].sort(compareBytes);
  if (
    diagnosticBytes.some((item, i) => !sameBytes(item, sortedDiagnostics[i]!)) ||
    diagnosticBytes.some((item, i) => i > 0 && sameBytes(item, diagnosticBytes[i - 1]!))
  )
    throw new TypeError("diagnostics must be sorted and unique");
  if (row.outcome === "refuse" && diagnostics.length === 0)
    throw new TypeError("refusal requires a diagnostic");
  let outcomeBytes: Uint8Array;
  if (row.outcome === "allow") outcomeBytes = uvarint(0);
  else if (row.outcome === "confirmation-required") {
    const reasons = denseArray(row.reasons, "reasons").map((item) =>
      requireText(item, "reason", { nonempty: true }),
    );
    if (reasons.length === 0) throw new TypeError("confirmation requires reasons");
    const sorted = [...reasons].sort(compareText);
    if (reasons.some((item, i) => item !== sorted[i]) || new Set(reasons).size !== reasons.length)
      throw new TypeError("confirmation reasons must be sorted and unique");
    outcomeBytes = concatBytes([
      uvarint(1),
      uvarint(reasons.length),
      ...reasons.map(lengthPrefixedText),
    ]);
  } else if (row.outcome === "refuse") outcomeBytes = uvarint(2);
  else throw new TypeError("invalid assessment outcome");
  return concatBytes([
    uvarint(2),
    lengthPrefixedText(requireCanonicalId("prep3_b3:", row.preparedId, "preparedId")),
    lengthPrefixedBytes(encodeOccurrence(projection)),
    lengthPrefixedBytes(encodeAdmissionPolicyBasisV1(row.policy)),
    lengthPrefixedBytes(outcomeBytes),
    uvarint(diagnostics.length),
    ...diagnosticBytes.map(lengthPrefixedBytes),
  ]);
}
function rememberOwnedAdmissionAssessmentV2(
  value: AdmissionAssessmentV2,
  payload: Uint8Array,
): AdmissionAssessmentV2 {
  OWNED_ADMISSION_ASSESSMENTS_V1.add(value);
  OWNED_ADMISSION_ASSESSMENT_BYTES_V1.set(
    value,
    concatBytes([
      lengthPrefixedText(value.assessmentId),
      lengthPrefixedText("admission-assessment-v4"),
      payload,
    ]),
  );
  return value;
}

export function admissionAssessmentV2(
  input: Omit<AdmissionAssessmentV2, "assessmentId">,
): AdmissionAssessmentV2 {
  const candidate = {
    ...input,
    assessmentId: "aa2_b3:",
  } as Record<string, unknown>;
  const outcome = candidate.outcome;
  if (outcome !== "allow" && outcome !== "confirmation-required" && outcome !== "refuse") {
    throw new TypeError("invalid assessment outcome");
  }
  const outcomeFields = outcome === "confirmation-required" ? ["reasons"] : [];
  const row = exactRecord(candidate, "admission assessment", [
    "revision",
    "assessmentId",
    "preparedId",
    "occurrence",
    "policy",
    "outcome",
    "diagnostics",
    ...outcomeFields,
  ]);
  if (row.revision !== 2) throw new TypeError("assessment revision must be 2");
  const common = {
    revision: 2 as const,
    assessmentId: "aa2_b3:" as const,
    preparedId: requireCanonicalId("prep3_b3:", row.preparedId, "preparedId"),
    occurrence: occurrence(row.occurrence),
    policy: decodeAdmissionPolicyBasisV1(encodeAdmissionPolicyBasisV1(row.policy)),
    diagnostics: Object.freeze(denseArray(row.diagnostics, "diagnostics").map(diagnostic)),
  };
  let draft: AdmissionAssessmentV2;
  if (outcome === "refuse") {
    draft = Object.freeze({
      ...common,
      outcome: "refuse",
      diagnostics: common.diagnostics as never,
    }) as AdmissionAssessmentV2;
  } else if (outcome === "allow") {
    draft = Object.freeze({ ...common, outcome: "allow" }) as AdmissionAssessmentV2;
  } else {
    draft = Object.freeze({
      ...common,
      outcome: "confirmation-required",
      reasons: Object.freeze(
        denseArray(row.reasons, "reasons").map((reason) =>
          requireText(reason, "reason", { nonempty: true }),
        ),
      ),
    }) as unknown as AdmissionAssessmentV2;
  }
  const payload = assessmentPayload(draft);
  const assessmentId = recordId("aa2_b3:", "admission-assessment-v4", payload);
  return rememberOwnedAdmissionAssessmentV2(
    Object.freeze({
      ...draft,
      assessmentId,
    }) as AdmissionAssessmentV2,
    payload,
  );
}

export function encodeAdmissionAssessmentV2(value: AdmissionAssessmentV2): Uint8Array {
  const owned =
    typeof value === "object" && value !== null && OWNED_ADMISSION_ASSESSMENTS_V1.has(value);
  const canonical = owned ? value : admissionAssessmentV2(value);
  if (canonical.assessmentId !== value.assessmentId)
    throw new TypeError("admission assessment id mismatch");
  let bytes = OWNED_ADMISSION_ASSESSMENT_BYTES_V1.get(canonical);
  if (bytes === undefined) {
    bytes = concatBytes([
      lengthPrefixedText(canonical.assessmentId),
      lengthPrefixedText("admission-assessment-v4"),
      assessmentPayload(canonical),
    ]);
    OWNED_ADMISSION_ASSESSMENT_BYTES_V1.set(canonical, bytes);
  }
  return new Uint8Array(bytes);
}
export function decodeAdmissionAssessmentV2(bytes: Uint8Array): AdmissionAssessmentV2 {
  const r = new CanonicalReader(bytes, "admission assessment");
  const recorded = r.readText("assessmentId");
  if (r.readText("domain") !== "admission-assessment-v4" || r.readUvarint("revision", 2) !== 2)
    throw new TypeError("invalid admission assessment domain");
  const preparedId = r.readText("preparedId");
  const occurrenceProjection = decodeOccurrence(r.readBytes("occurrence"));
  const policy = decodeAdmissionPolicyBasisV1(r.readBytes("policy"));
  const outcome = new CanonicalReader(r.readBytes("outcome"), "assessment outcome");
  const tag = outcome.readUvarint("kind", 2);
  let resultInput: unknown;
  if (tag === 0) {
    resultInput = {
      revision: 2,
      preparedId,
      occurrence: occurrenceProjection,
      policy,
      outcome: "allow",
      diagnostics: [],
    };
  } else if (tag === 1) {
    const reasons = Array.from({ length: outcome.readUvarint("reasonCount") }, (_, i) =>
      outcome.readText(`reason.${i}`),
    );
    resultInput = {
      revision: 2,
      preparedId,
      occurrence: occurrenceProjection,
      policy,
      outcome: "confirmation-required",
      reasons,
      diagnostics: [],
    };
  } else
    resultInput = {
      revision: 2,
      preparedId,
      occurrence: occurrenceProjection,
      policy,
      outcome: "refuse",
      diagnostics: [],
    };
  outcome.finish();
  const diagnostics = Array.from({ length: r.readUvarint("diagnosticCount") }, (_, i) =>
    decodeDiagnostic(r.readBytes(`diagnostic.${i}`)),
  );
  r.finish();
  resultInput = { ...(resultInput as Record<string, unknown>), diagnostics };
  const result = admissionAssessmentV2(resultInput as Omit<AdmissionAssessmentV2, "assessmentId">);
  if (result.assessmentId !== recorded) throw new TypeError("admission assessment id mismatch");
  exactIdRecord(bytes, () => encodeAdmissionAssessmentV2(result));
  return result;
}
/** @internal Admit foreign data once; exact owner-produced values reuse identity. */
export function admitCanonicalAdmissionAssessmentV2(
  value: AdmissionAssessmentV2,
): AdmissionAssessmentV2 {
  if (typeof value === "object" && value !== null && OWNED_ADMISSION_ASSESSMENTS_V1.has(value)) {
    return value;
  }
  return decodeAdmissionAssessmentV2(encodeAdmissionAssessmentV2(value));
}

export function validateAdmissionAssessmentV2(
  value: AdmissionAssessmentV2,
  prepared: PreparedRevisionV3,
): AdmissionAssessmentV2 {
  const assessment = admitCanonicalAdmissionAssessmentV2(value);
  if (
    assessment.preparedId !== prepared.preparedId ||
    assessment.occurrence.requestId !== prepared.occurrenceRequest.requestId ||
    assessment.occurrence.normalizedProjectRevisionId !==
      prepared.normalizedProject.normalizedProjectRevisionId ||
    assessment.occurrence.kind !== prepared.occurrenceRequest.kind
  ) {
    throw new TypeError("admission assessment cross-reference mismatch");
  }
  return assessment;
}

/** Row rules trail the proof only when present, as their canonical key; they require a confirmation. */
/**
 * The proof's optional rules follow its confirmation, so a proof without them encodes as before:
 * row rules alone are one text; with renames, the row rules text (empty when none) and the renames
 * text follow.
 */
function admissionProofPayload(value: AcceptedAdmissionProofV3): Uint8Array {
  const row = exactRecord(
    value,
    "admission proof",
    ["revision", "proofId", "preparedRevisionId", "assessment"],
    ["confirmationId", "rowRules", "renames"],
  );
  const assessment = exactRecord(row.assessment, "admission proof assessment", [
    "kind",
    "admissionAssessmentId",
  ]);
  if (row.revision !== 3 || assessment.kind !== "admission-assessment")
    throw new TypeError("invalid admission proof literal");
  if ((row.rowRules !== undefined || row.renames !== undefined) && row.confirmationId === undefined)
    throw new TypeError("admission proof row rules and renames require a confirmation");
  const rowRules =
    row.rowRules === undefined ? "" : shapeRowRulesKey(ownShapeRowRules(row.rowRules));
  return concatBytes([
    uvarint(3),
    lengthPrefixedText(
      requireCanonicalId("prep3_b3:", row.preparedRevisionId, "preparedRevisionId"),
    ),
    uvarint(0),
    lengthPrefixedText(
      requireCanonicalId("aa2_b3:", assessment.admissionAssessmentId, "admissionAssessmentId"),
    ),
    row.confirmationId === undefined
      ? uvarint(0)
      : concatBytes([
          uvarint(1),
          lengthPrefixedText(requireText(row.confirmationId, "confirmationId", { nonempty: true })),
        ]),
    ...(row.renames === undefined
      ? row.rowRules === undefined
        ? []
        : [lengthPrefixedText(rowRules)]
      : [
          lengthPrefixedText(rowRules),
          lengthPrefixedText(shapeRenamesKey(ownShapeRenames(row.renames))),
        ]),
  ]);
}
export function acceptedAdmissionProofV3(
  input: Omit<AcceptedAdmissionProofV3, "proofId">,
): AcceptedAdmissionProofV3 {
  const draft = { ...input, proofId: "aap3_b3:" } as AcceptedAdmissionProofV3;
  return Object.freeze({
    revision: 3,
    proofId: recordId("aap3_b3:", "accepted-admission-proof-v3", admissionProofPayload(draft)),
    preparedRevisionId: requireCanonicalId(
      "prep3_b3:",
      input.preparedRevisionId,
      "preparedRevisionId",
    ),
    assessment: Object.freeze({
      kind: "admission-assessment" as const,
      admissionAssessmentId: requireCanonicalId(
        "aa2_b3:",
        input.assessment.admissionAssessmentId,
        "admissionAssessmentId",
      ),
    }),
    ...(input.confirmationId === undefined
      ? {}
      : {
          confirmationId: requireText(input.confirmationId, "confirmationId", { nonempty: true }),
        }),
    ...(input.rowRules === undefined ? {} : { rowRules: ownShapeRowRules(input.rowRules) }),
    ...(input.renames === undefined ? {} : { renames: ownShapeRenames(input.renames) }),
  });
}
export function encodeAcceptedAdmissionProofV3(value: AcceptedAdmissionProofV3): Uint8Array {
  const canonical = acceptedAdmissionProofV3(value);
  if (canonical.proofId !== value.proofId) throw new TypeError("admission proof id mismatch");
  return concatBytes([
    lengthPrefixedText(value.proofId),
    lengthPrefixedText("accepted-admission-proof-v3"),
    admissionProofPayload(canonical),
  ]);
}
export function decodeAcceptedAdmissionProofV3(bytes: Uint8Array): AcceptedAdmissionProofV3 {
  const r = new CanonicalReader(bytes, "admission proof");
  const recorded = r.readText("proofId");
  if (r.readText("domain") !== "accepted-admission-proof-v3" || r.readUvarint("revision", 3) !== 3)
    throw new TypeError("invalid admission proof domain");
  const preparedRevisionId = r.readText("preparedRevisionId");
  if (r.readUvarint("assessment.arm", 0) !== 0)
    throw new TypeError("invalid admission assessment arm");
  const admissionAssessmentId = r.readText("admissionAssessmentId");
  const confirmationId = readOptional(r, "confirmation", () => r.readText("confirmationId"));
  const rowRulesText = r.remaining() === 0 ? undefined : r.readText("rowRules");
  const renames =
    r.remaining() === 0 ? undefined : ownShapeRenames(JSON.parse(r.readText("renames")));
  const rowRules =
    rowRulesText === undefined || (rowRulesText === "" && renames !== undefined)
      ? undefined
      : ownShapeRowRules(JSON.parse(rowRulesText));
  r.finish();
  const result = acceptedAdmissionProofV3({
    revision: 3,
    preparedRevisionId: preparedRevisionId as `prep3_b3:${string}`,
    assessment: {
      kind: "admission-assessment",
      admissionAssessmentId: admissionAssessmentId as `aa2_b3:${string}`,
    },
    ...(confirmationId === undefined ? {} : { confirmationId }),
    ...(rowRules === undefined ? {} : { rowRules }),
    ...(renames === undefined ? {} : { renames }),
  });
  if (result.proofId !== recorded) throw new TypeError("admission proof id mismatch");
  exactIdRecord(bytes, () => encodeAcceptedAdmissionProofV3(result));
  return result;
}
export function validateAcceptedAdmissionProofV3(
  value: AcceptedAdmissionProofV3,
  assessment: AdmissionAssessmentV2,
): AcceptedAdmissionProofV3 {
  const proof = acceptedAdmissionProofV3(value);
  if (
    proof.preparedRevisionId !== assessment.preparedId ||
    proof.assessment.admissionAssessmentId !== assessment.assessmentId ||
    assessment.outcome === "refuse" ||
    (assessment.outcome === "confirmation-required" && proof.confirmationId === undefined) ||
    (assessment.outcome === "allow" &&
      proof.confirmationId !== undefined &&
      proof.rowRules === undefined &&
      proof.renames === undefined)
  )
    throw new TypeError("admission proof and assessment do not correspond");
  return proof;
}

function decodeWorkspaceRef(
  bytes: Uint8Array,
): import("./project-preparation-foundation.js").WorkspaceRevisionRefV2 {
  const r = new CanonicalReader(bytes, "workspace ref");
  const value = Object.freeze({
    attachmentId: r.readText("attachmentId"),
    bindingIncarnation: r.readUvarint("bindingIncarnation"),
    generation: r.readUvarint("generation"),
    contentId: requireCanonicalId("b3:", r.readText("contentId"), "contentId"),
  });
  r.finish();
  exactIdRecord(bytes, () => encodeWorkspaceRevisionRefV2(value));
  return value;
}
function deliveryContentIds(
  value: unknown,
  field: "debugArtifactIds" | "serverPieceIds" | "libraryModuleIds" | "publicationPieceIds",
): readonly `b3:${string}`[] | undefined {
  if (value === undefined) return undefined;
  const ids = denseArray(value, `delivery ${field}`).map((id) =>
    requireCanonicalId("b3:", id, field),
  );
  if (ids.some((id, index) => index > 0 && ids[index - 1]! >= id)) {
    throw new TypeError(`delivery ${field} must be sorted and unique`);
  }
  return ids.length === 0 ? undefined : Object.freeze(ids);
}
const deliveryDebugArtifactIds = (value: unknown) => deliveryContentIds(value, "debugArtifactIds");
const deliveryServerPieceIds = (value: unknown) => deliveryContentIds(value, "serverPieceIds");
const deliveryLibraryModuleIds = (value: unknown) => deliveryContentIds(value, "libraryModuleIds");
const deliveryPublicationPieceIds = (value: unknown) =>
  deliveryContentIds(value, "publicationPieceIds");

/**
 * What each interpreted id of a delivery names: a unit or a record. History pairs each sidecar
 * under that scheme and the retained publication read binds its data file to it, so both resolve
 * the kinds here. An id listed as both a unit and a record refuses. A record's binding parts
 * (`partIds`) are plain content ids and are not listed.
 */
export function deliveryInterpretedArtifactKindsV1(
  interpreted: ProjectDeliveryInterpretedV1 | undefined,
): ReadonlyMap<`b3:${string}`, "unit" | "record"> {
  const kinds = new Map<`b3:${string}`, "unit" | "record">();
  if (interpreted === undefined) return kinds;
  for (const id of interpreted.unitIds) kinds.set(id, "unit");
  for (const id of [interpreted.clientRecordId, interpreted.serverRecordId]) {
    if (id === null) continue;
    if (kinds.get(id) === "unit")
      throw new TypeError("delivery interpreted id names both a unit and a record");
    kinds.set(id, "record");
  }
  return kinds;
}

function sortedDeliveryIds(value: unknown, field: string): readonly `b3:${string}`[] {
  const ids = denseArray(value, `delivery interpreted ${field}`).map((id) =>
    requireCanonicalId("b3:", id, field),
  );
  if (ids.some((id, index) => index > 0 && ids[index - 1]! >= id)) {
    throw new TypeError(`delivery interpreted ${field} must be sorted and unique`);
  }
  return Object.freeze(ids);
}

/** The interpreted closure: at least one record, units and parts sorted and unique, no unit a record. */
function deliveryInterpreted(value: unknown): ProjectDeliveryInterpretedV1 | undefined {
  if (value === undefined) return undefined;
  const row = exactRecord(value, "delivery interpreted", [
    "clientRecordId",
    "serverRecordId",
    "unitIds",
    "partIds",
  ]);
  const record = (id: unknown, field: string) =>
    id === null ? null : requireCanonicalId("b3:", id, field);
  const clientRecordId = record(row.clientRecordId, "clientRecordId");
  const serverRecordId = record(row.serverRecordId, "serverRecordId");
  if (clientRecordId === null && serverRecordId === null) {
    throw new TypeError("delivery interpreted closure names no NF record");
  }
  const interpreted = Object.freeze({
    clientRecordId,
    serverRecordId,
    unitIds: sortedDeliveryIds(row.unitIds, "unitIds"),
    partIds: sortedDeliveryIds(row.partIds, "partIds"),
  });
  deliveryInterpretedArtifactKindsV1(interpreted);
  return interpreted;
}

// ── Delivery intent id-list chunks ──────────────────────────────────────────
//
// Problem: the intent names about 330 ids and is written as a history object per acceptance,
// though an App text edit changes about 26 of them.
//
// Example: server pieces [p1 .. p124]; an edit replaces p57 by p57'. Each list is cut after every
// id whose last byte is below 0x10, so p57' lands in the chunk that held p57 (or, when p57 or p57'
// ends a chunk, that chunk and the next). The intent root names chunk ids; the other chunks keep
// their ids and are not written again. The intent id hashes the root, and each chunk id hashes its
// ids, so the intent id still commits to every id.

// Every listed id and chunk id is `b3:` and 32 lowercase hex digits: a list stores each as its 16
// digest bytes behind the count.
const DELIVERY_ID_CHUNK_DOMAIN = "project-delivery-id-chunk-v2";
const DELIVERY_ID_CHUNK_HEAD = lengthPrefixedText(DELIVERY_ID_CHUNK_DOMAIN);
const DELIVERY_INTENT_DOMAIN_V4 = "project-delivery-intent-v5";
const DELIVERY_INTENT_BUNDLE_DOMAIN_V4 = "project-delivery-intent-bundle-v5";

/** One content-defined chunk of a delivery intent id list: its `b3:` content id and bytes. */
export interface ProjectDeliveryIdChunkV1 {
  readonly id: `b3:${string}`;
  readonly bytes: Uint8Array;
}

/** A chunk the decoder's resolver did not hold. */
export class ProjectDeliveryIntentChunkMissingError extends TypeError {
  constructor(readonly chunkId: `b3:${string}`) {
    super(`delivery intent id chunk ${chunkId} is absent`);
    this.name = "ProjectDeliveryIntentChunkMissingError";
  }
}

/** `head`, the count of `ids` and each id's digest bytes. */
function idDigestList(head: Uint8Array, ids: readonly string[]): Uint8Array {
  const count = uvarint(ids.length);
  const bytes = new Uint8Array(
    head.byteLength + count.byteLength + ids.length * CANONICAL_DIGEST_BYTES,
  );
  bytes.set(head);
  bytes.set(count, head.byteLength);
  let offset = head.byteLength + count.byteLength;
  for (const id of ids) {
    writeIdDigest(bytes, offset, id, "b3:".length);
    offset += CANONICAL_DIGEST_BYTES;
  }
  return bytes;
}
/** `count` ids stored as digest bytes ({@link idDigestList}) after the count. */
function readIdDigestList(r: CanonicalReader, field: string): `b3:${string}`[] {
  const count = r.readUvarint(`${field}.count`, Math.floor(r.remaining() / CANONICAL_DIGEST_BYTES));
  const ids: `b3:${string}`[] = [];
  for (let index = 0; index < count; index += 1)
    ids.push(r.readIdDigest(`${field}.${index}`, "b3:"));
  return ids;
}

function deliveryIdChunk(ids: readonly string[]): ProjectDeliveryIdChunkV1 {
  const bytes = idDigestList(DELIVERY_ID_CHUNK_HEAD, ids);
  return Object.freeze({ id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes });
}

/** The most ids one content-defined chunk holds. */
export const ID_CHUNK_MAX = 256;

/**
 * A list of hex-digest ids cut into content-defined chunks: a chunk ends after each id whose last
 * digest byte (its last two hex digits) is below 0x10, after {@link ID_CHUNK_MAX} ids, and at the
 * end of the list. About one id in 16 ends a chunk, so changing one id changes the chunk that holds
 * it (and at most its neighbour). The delivery intent's id lists and accepted history's retention
 * tree use it.
 */
export function contentDefinedIdChunks(ids: readonly string[]): readonly (readonly string[])[] {
  const chunks: string[][] = [];
  let start = 0;
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    if (
      index === ids.length - 1 ||
      index - start + 1 === ID_CHUNK_MAX ||
      id.charCodeAt(id.length - 2) === 0x30 /* "0" */
    ) {
      chunks.push(ids.slice(start, index + 1));
      start = index + 1;
    }
  }
  return chunks;
}

/** A stored chunk with the ids it holds, by its first id: what a later intent reuses. */
type DeliveryIdChunkEntry = Readonly<{ ids: readonly string[]; chunk: ProjectDeliveryIdChunkV1 }>;
type DeliveryIdChunkBasis = ReadonlyMap<string, DeliveryIdChunkEntry>;

/**
 * The chunks of `ids`. A chunk whose ids equal a chunk of `basis` is that chunk: its bytes and id
 * are a function of its ids alone. Each chunk is recorded in `seen` for the next intent.
 */
function deliveryIdChunks(
  ids: readonly string[] | undefined,
  basis: DeliveryIdChunkBasis | undefined,
  assertReuse: boolean,
  seen: Map<string, DeliveryIdChunkEntry>,
): readonly ProjectDeliveryIdChunkV1[] {
  if (ids === undefined) return [];
  return contentDefinedIdChunks(ids).map((chunkIds) => {
    const known = basis?.get(chunkIds[0]!);
    let entry: DeliveryIdChunkEntry;
    if (
      known !== undefined &&
      known.ids.length === chunkIds.length &&
      known.ids.every((id, index) => id === chunkIds[index])
    ) {
      if (assertReuse && deliveryIdChunk(chunkIds).id !== known.chunk.id)
        throw new Error("a reused delivery id chunk differs from its ids (KARST_REUSE_ASSERT)");
      entry = known;
    } else {
      entry = Object.freeze({ ids: chunkIds, chunk: deliveryIdChunk(chunkIds) });
    }
    seen.set(chunkIds[0]!, entry);
    return entry.chunk;
  });
}

function decodeDeliveryIdChunk(id: `b3:${string}`, bytes: Uint8Array): readonly string[] {
  if (hashCanonicalId("b3:", bytes) !== id)
    throw new TypeError("delivery intent id chunk does not hash to its id");
  const r = new CanonicalReader(bytes, "delivery id chunk");
  if (r.readText("domain") !== DELIVERY_ID_CHUNK_DOMAIN)
    throw new TypeError("invalid delivery id chunk domain");
  const ids = readIdDigestList(r, "id");
  r.finish();
  return ids;
}

const NO_HEAD = new Uint8Array(0);
function chunkIdList(chunks: readonly ProjectDeliveryIdChunkV1[]): Uint8Array {
  return idDigestList(
    NO_HEAD,
    chunks.map((chunk) => chunk.id),
  );
}

/** An intent's validated id lists. */
interface DeliveryIdListsV4 {
  readonly debugArtifactIds: readonly string[] | undefined;
  readonly interpreted: ProjectDeliveryInterpretedV1 | undefined;
  readonly serverPieceIds: readonly string[] | undefined;
  readonly libraryModuleIds: readonly string[] | undefined;
  readonly publicationPieceIds: readonly string[] | undefined;
}

/** Every chunk of the intent's lists in root order, and the lists' stored (chunk id) bytes. */
function deliveryStoredLists(
  {
    debugArtifactIds,
    interpreted,
    serverPieceIds,
    libraryModuleIds,
    publicationPieceIds,
  }: DeliveryIdListsV4,
  basis: DeliveryIdChunkBasis | undefined,
): {
  readonly chunks: readonly ProjectDeliveryIdChunkV1[];
  readonly bytes: readonly Uint8Array[];
  readonly basis: DeliveryIdChunkBasis;
} {
  const seen = new Map<string, DeliveryIdChunkEntry>();
  const assertReuse = basis !== undefined && reuseAssertEnabled();
  const chunksOf = (ids: readonly string[] | undefined) =>
    deliveryIdChunks(ids, basis, assertReuse, seen);
  const debug = chunksOf(debugArtifactIds);
  const units = chunksOf(interpreted?.unitIds);
  const parts = chunksOf(interpreted?.partIds);
  const pieces = chunksOf(serverPieceIds);
  const library = chunksOf(libraryModuleIds);
  const publication = chunksOf(publicationPieceIds);
  return {
    basis: seen,
    chunks: [...debug, ...units, ...parts, ...pieces, ...library, ...publication],
    bytes: [
      chunkIdList(debug),
      optional(
        interpreted === undefined
          ? undefined
          : concatBytes([
              optional(
                interpreted.clientRecordId === null
                  ? undefined
                  : lengthPrefixedText(interpreted.clientRecordId),
              ),
              optional(
                interpreted.serverRecordId === null
                  ? undefined
                  : lengthPrefixedText(interpreted.serverRecordId),
              ),
              chunkIdList(units),
              chunkIdList(parts),
            ]),
      ),
      chunkIdList(pieces),
      chunkIdList(library),
      chunkIdList(publication),
    ],
  };
}

/**
 * The stored payload of `value` (its id preimage after the domain) and its id-list chunks, from
 * its id lists as `projectDeliveryIntentV4` validated them.
 */
function deliveryPayload(
  value: ProjectDeliveryIntentV4,
  validated: DeliveryIdListsV4,
  basis: DeliveryIdChunkBasis | undefined,
): {
  readonly payload: Uint8Array;
  readonly chunks: readonly ProjectDeliveryIdChunkV1[];
  readonly basis: DeliveryIdChunkBasis;
} {
  const row = exactRecord(
    value,
    "delivery intent",
    [
      "revision",
      "intentId",
      "head",
      "sourceManifestId",
      "projectAssetManifestId",
      "content",
      "normalizedProjectRevisionId",
      "sourceTarget",
      "clientArtifactId",
      "serverArtifactId",
      "browserShellRuntimeId",
      "servingContractId",
    ],
    [
      "ecosystem",
      "style",
      "debugArtifactIds",
      "interpreted",
      "serverPieceIds",
      "libraryModuleIds",
      "publicationPieceIds",
    ],
  );
  if (row.revision !== 4) throw new TypeError("delivery intent revision must be 4");
  const head = decodeHead(encodeFinalProjectHeadRefV2(row.head));
  const normalized = requireCanonicalId(
    "npr2_b3:",
    row.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  if (head.projectId !== normalized) throw new TypeError("delivery head project mismatch");
  const sourceTarget = decodeCertifiedSourceTargetV1(
    encodeCertifiedSourceTargetV1(row.sourceTarget as ProjectDeliveryIntentV4["sourceTarget"]),
  );
  if (!sameBytes(encodeFinalProjectHeadRefV2(sourceTarget.head), encodeFinalProjectHeadRefV2(head)))
    throw new TypeError("delivery source target head mismatch");
  const content = exactRecord(
    row.content,
    "delivery content",
    (row.content as { kind?: unknown }).kind === "install-required"
      ? ["kind", "expectedWorkspaceRevision"]
      : ["kind", "acknowledgement"],
  );
  let contentBytes: Uint8Array;
  if (content.kind === "install-required")
    contentBytes = concatBytes([
      uvarint(0),
      content.expectedWorkspaceRevision === null
        ? uvarint(0)
        : concatBytes([
            uvarint(1),
            lengthPrefixedBytes(encodeWorkspaceRevisionRefV2(content.expectedWorkspaceRevision)),
          ]),
    ]);
  else if (content.kind === "already-synchronized")
    contentBytes = concatBytes([
      uvarint(1),
      lengthPrefixedBytes(encodeProjectContentAcknowledgement(content.acknowledgement)),
    ]);
  else throw new TypeError("invalid delivery content arm");
  let styleBytes: Uint8Array | undefined;
  if (row.style !== undefined) {
    const styleRow = exactRecord(row.style, "delivery style", [
      "acceptedStyleStateId",
      "styleArtifactId",
    ]);
    styleBytes = concatBytes([
      lengthPrefixedText(
        requireCanonicalId("ass1_b3:", styleRow.acceptedStyleStateId, "acceptedStyleStateId"),
      ),
      lengthPrefixedText(requireCanonicalId("b3:", styleRow.styleArtifactId, "styleArtifactId")),
    ]);
  }
  const lists = deliveryStoredLists(validated, basis);
  return {
    payload: concatBytes([
      uvarint(4),
      lengthPrefixedBytes(encodeFinalProjectHeadRefV2(head)),
      lengthPrefixedText(requireCanonicalId("sm1_b3:", row.sourceManifestId, "sourceManifestId")),
      lengthPrefixedText(
        requireCanonicalId("pam1_b3:", row.projectAssetManifestId, "projectAssetManifestId"),
      ),
      lengthPrefixedBytes(contentBytes),
      lengthPrefixedText(normalized),
      lengthPrefixedBytes(encodeCertifiedSourceTargetV1(sourceTarget)),
      lengthPrefixedText(requireText(row.clientArtifactId, "clientArtifactId", { nonempty: true })),
      lengthPrefixedText(requireText(row.serverArtifactId, "serverArtifactId", { nonempty: true })),
      row.ecosystem === undefined
        ? uvarint(0)
        : concatBytes([
            uvarint(1),
            lengthPrefixedBytes(encodeEcosystemCandidateIdentityV1(row.ecosystem)),
          ]),
      optional(styleBytes === undefined ? undefined : lengthPrefixedBytes(styleBytes)),
      lengthPrefixedText(
        requireText(row.browserShellRuntimeId, "browserShellRuntimeId", { nonempty: true }),
      ),
      lengthPrefixedText(
        requireText(row.servingContractId, "servingContractId", { nonempty: true }),
      ),
      ...lists.bytes,
    ]),
    chunks: lists.chunks,
    basis: lists.basis,
  };
}

/** The root bytes and chunks of an owned intent, and its chunks by first id. */
interface StoredDeliveryIntentV4 {
  readonly root: Uint8Array;
  readonly chunks: readonly ProjectDeliveryIdChunkV1[];
  readonly basis: DeliveryIdChunkBasis;
}
const OWNED_DELIVERY_INTENT_STORED_V4 = new WeakMap<object, StoredDeliveryIntentV4>();
/** Roots this module built or decoded, with their root bytes. */
const OWNED_DELIVERY_INTENT_ROOTS_V4 = new WeakMap<object, Uint8Array>();

/**
 * The owned canonical intent of `input`. `basis`, an intent this module owns (the previous build's),
 * lends its id-list chunks: a chunk of `input` with the same ids is that chunk, not encoded and
 * hashed again.
 */
export function projectDeliveryIntentV4(
  input: Omit<ProjectDeliveryIntentV4, "intentId">,
  basis?: ProjectDeliveryIntentV4,
): ProjectDeliveryIntentV4 {
  if (owned(OWNED_DELIVERY_INTENTS_V4, input)) return input as ProjectDeliveryIntentV4;
  const draft = { ...input, intentId: "pdi4_b3:" } as ProjectDeliveryIntentV4;
  const content =
    input.content.kind === "already-synchronized"
      ? Object.freeze({
          kind: "already-synchronized" as const,
          acknowledgement: canonicalProjectContentAcknowledgement(input.content.acknowledgement),
        })
      : Object.freeze({
          kind: "install-required" as const,
          expectedWorkspaceRevision:
            input.content.expectedWorkspaceRevision === null
              ? null
              : decodeWorkspaceRef(
                  encodeWorkspaceRevisionRefV2(input.content.expectedWorkspaceRevision),
                ),
        });
  const styleValue =
    input.style === undefined
      ? undefined
      : Object.freeze({
          acceptedStyleStateId: requireCanonicalId(
            "ass1_b3:",
            input.style.acceptedStyleStateId,
            "acceptedStyleStateId",
          ),
          styleArtifactId: requireCanonicalId(
            "b3:",
            input.style.styleArtifactId,
            "styleArtifactId",
          ),
        });
  const sourceTarget = decodeCertifiedSourceTargetV1(
    encodeCertifiedSourceTargetV1(input.sourceTarget),
  );
  const debugArtifactIds = deliveryDebugArtifactIds(input.debugArtifactIds);
  const interpreted = deliveryInterpreted(input.interpreted);
  const serverPieceIds = deliveryServerPieceIds(input.serverPieceIds);
  const libraryModuleIds = deliveryLibraryModuleIds(input.libraryModuleIds);
  const publicationPieceIds = deliveryPublicationPieceIds(input.publicationPieceIds);
  const stored = deliveryPayload(
    draft,
    { debugArtifactIds, interpreted, serverPieceIds, libraryModuleIds, publicationPieceIds },
    basis === undefined ? undefined : OWNED_DELIVERY_INTENT_STORED_V4.get(basis)?.basis,
  );
  const domain = lengthPrefixedText(DELIVERY_INTENT_DOMAIN_V4);
  const intentId = hashCanonicalId(
    "pdi4_b3:",
    concatBytes([domain, stored.payload]),
  ) as ProjectDeliveryIntentIdV4;
  const value = remember(
    OWNED_DELIVERY_INTENTS_V4,
    Object.freeze({
      revision: 4,
      intentId,
      head: decodeHead(encodeFinalProjectHeadRefV2(input.head)),
      sourceManifestId: requireCanonicalId("sm1_b3:", input.sourceManifestId, "sourceManifestId"),
      projectAssetManifestId: requireCanonicalId(
        "pam1_b3:",
        input.projectAssetManifestId,
        "projectAssetManifestId",
      ),
      content,
      normalizedProjectRevisionId: requireCanonicalId(
        "npr2_b3:",
        input.normalizedProjectRevisionId,
        "normalizedProjectRevisionId",
      ),
      sourceTarget,
      clientArtifactId: requireText(input.clientArtifactId, "clientArtifactId", { nonempty: true }),
      serverArtifactId: requireText(input.serverArtifactId, "serverArtifactId", { nonempty: true }),
      ...(input.ecosystem === undefined ? {} : { ecosystem: ecosystem(input.ecosystem) }),
      ...(styleValue === undefined ? {} : { style: styleValue }),
      browserShellRuntimeId: requireText(input.browserShellRuntimeId, "browserShellRuntimeId", {
        nonempty: true,
      }),
      servingContractId: requireText(input.servingContractId, "servingContractId", {
        nonempty: true,
      }),
      ...(debugArtifactIds === undefined ? {} : { debugArtifactIds }),
      ...(interpreted === undefined ? {} : { interpreted }),
      ...(serverPieceIds === undefined ? {} : { serverPieceIds }),
      ...(libraryModuleIds === undefined ? {} : { libraryModuleIds }),
      ...(publicationPieceIds === undefined ? {} : { publicationPieceIds }),
    }),
  );
  OWNED_DELIVERY_INTENT_STORED_V4.set(
    value,
    Object.freeze({
      root: concatBytes([lengthPrefixedText(intentId), domain, stored.payload]),
      chunks: Object.freeze(stored.chunks),
      basis: stored.basis,
    }),
  );
  return value;
}
/** The owned canonical intent of `value`: itself when this module built or decoded it. */
export function admitProjectDeliveryIntentV4(
  value: ProjectDeliveryIntentV4,
): ProjectDeliveryIntentV4 {
  const canonical = projectDeliveryIntentV4(value);
  if (canonical.intentId !== value.intentId) throw new TypeError("delivery intent id mismatch");
  return canonical;
}
function storedDeliveryIntentV4(value: ProjectDeliveryIntentV4): StoredDeliveryIntentV4 {
  return OWNED_DELIVERY_INTENT_STORED_V4.get(admitProjectDeliveryIntentV4(value))!;
}
/**
 * The stored root of `value`: the intent with each id list replaced by its chunk ids. Its bytes
 * after the id are the id preimage; {@link projectDeliveryIntentChunksV4} holds the chunks it names.
 */
export function encodeProjectDeliveryIntentV4(value: ProjectDeliveryIntentV4): Uint8Array {
  return new Uint8Array(storedDeliveryIntentV4(value).root);
}
/** The distinct id-list chunks the root of `value` names, in root order. */
export function projectDeliveryIntentChunksV4(
  value: ProjectDeliveryIntentV4,
): readonly ProjectDeliveryIdChunkV1[] {
  const seen = new Set<string>();
  const chunks: ProjectDeliveryIdChunkV1[] = [];
  for (const chunk of storedDeliveryIntentV4(value).chunks) {
    if (seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    chunks.push(Object.freeze({ id: chunk.id, bytes: new Uint8Array(chunk.bytes) }));
  }
  return Object.freeze(chunks);
}

/**
 * Read stored root bytes. `chunk` expands one chunk id into its ids; the result is the input of
 * {@link projectDeliveryIntentV4} and the recorded intent id.
 */
function readDeliveryRoot(
  bytes: Uint8Array,
  chunk: (id: `b3:${string}`) => readonly string[],
): { readonly recorded: string; readonly input: Omit<ProjectDeliveryIntentV4, "intentId"> } {
  const r = new CanonicalReader(bytes, "delivery intent");
  const recorded = r.readText("intentId");
  if (r.readText("domain") !== DELIVERY_INTENT_DOMAIN_V4 || r.readUvarint("revision", 4) !== 4)
    throw new TypeError("invalid delivery intent domain");
  const head = decodeHead(r.readBytes("head"));
  const sourceManifestId = r.readText("sourceManifestId");
  const projectAssetManifestId = r.readText("projectAssetManifestId");
  const contentReader = new CanonicalReader(r.readBytes("content"), "delivery content");
  const contentTag = contentReader.readUvarint("kind", 1);
  const content =
    contentTag === 0
      ? (() => {
          const expected = readOptional(contentReader, "expected", () =>
            decodeWorkspaceRef(contentReader.readBytes("workspace")),
          );
          return { kind: "install-required" as const, expectedWorkspaceRevision: expected ?? null };
        })()
      : {
          kind: "already-synchronized" as const,
          acknowledgement: decodeProjectContentAcknowledgement(
            contentReader.readBytes("acknowledgement"),
          ),
        };
  contentReader.finish();
  const normalizedProjectRevisionId = r.readText("normalizedProjectRevisionId");
  const sourceTarget = decodeCertifiedSourceTargetV1(r.readBytes("sourceTarget"));
  const clientArtifactId = r.readText("clientArtifactId");
  const serverArtifactId = r.readText("serverArtifactId");
  const ecosystemValue = readOptional(r, "ecosystem", () =>
    decodeEcosystemCandidateIdentityV1(r.readBytes("ecosystem.value")),
  );
  const styleBytes = readOptional(r, "style", () => r.readBytes("style.value"));
  let styleValue: ProjectDeliveryIntentV4["style"];
  if (styleBytes !== undefined) {
    const styleReader = new CanonicalReader(styleBytes, "delivery style");
    styleValue = {
      acceptedStyleStateId: styleReader.readText("acceptedStyleStateId") as `ass1_b3:${string}`,
      styleArtifactId: styleReader.readText("styleArtifactId") as `b3:${string}`,
    };
    styleReader.finish();
  }
  const browserShellRuntimeId = r.readText("browserShellRuntimeId");
  const servingContractId = r.readText("servingContractId");
  const list = (field: string): `b3:${string}`[] => {
    const ids: `b3:${string}`[] = [];
    for (const id of readIdDigestList(r, `${field}.chunk`))
      for (const item of chunk(id)) ids.push(item as `b3:${string}`);
    return ids;
  };
  const present = (ids: `b3:${string}`[]) => (ids.length === 0 ? undefined : ids);
  const debugArtifactIds = present(list("debugArtifactIds"));
  const interpreted = readOptional(r, "interpreted", () => ({
    clientRecordId:
      readOptional(r, "interpreted.clientRecord", () => r.readText("interpreted.clientRecordId")) ??
      null,
    serverRecordId:
      readOptional(r, "interpreted.serverRecord", () => r.readText("interpreted.serverRecordId")) ??
      null,
    unitIds: list("interpreted.unitIds"),
    partIds: list("interpreted.partIds"),
  }));
  const serverPieceIds = present(list("serverPieceIds"));
  const libraryModuleIds = present(list("libraryModuleIds"));
  const publicationPieceIds = present(list("publicationPieceIds"));
  r.finish();
  return {
    recorded,
    input: {
      revision: 4,
      head,
      sourceManifestId: sourceManifestId as `sm1_b3:${string}`,
      projectAssetManifestId: projectAssetManifestId as `pam1_b3:${string}`,
      content,
      normalizedProjectRevisionId: normalizedProjectRevisionId as `npr2_b3:${string}`,
      sourceTarget,
      clientArtifactId,
      serverArtifactId,
      ...(ecosystemValue === undefined ? {} : { ecosystem: ecosystemValue }),
      ...(styleValue === undefined ? {} : { style: styleValue }),
      browserShellRuntimeId,
      servingContractId,
      ...(debugArtifactIds === undefined ? {} : { debugArtifactIds }),
      ...(interpreted === undefined
        ? {}
        : { interpreted: interpreted as ProjectDeliveryInterpretedV1 }),
      ...(serverPieceIds === undefined ? {} : { serverPieceIds }),
      ...(libraryModuleIds === undefined ? {} : { libraryModuleIds }),
      ...(publicationPieceIds === undefined ? {} : { publicationPieceIds }),
    },
  };
}

/**
 * Decode stored root bytes, resolving each chunk id through `chunk`. An absent chunk throws
 * {@link ProjectDeliveryIntentChunkMissingError}; a chunk that does not hash to its id, a
 * noncanonical cut or any other noncanonical byte refuses: the root must re-encode exactly.
 */
export function decodeProjectDeliveryIntentV4(
  bytes: Uint8Array,
  chunk: (id: `b3:${string}`) => Uint8Array | undefined,
): ProjectDeliveryIntentV4 {
  const { recorded, input } = readDeliveryRoot(bytes, (id) => {
    const chunkBytes = chunk(id);
    if (chunkBytes === undefined) throw new ProjectDeliveryIntentChunkMissingError(id);
    return decodeDeliveryIdChunk(id, chunkBytes);
  });
  const result = projectDeliveryIntentV4(input);
  if (result.intentId !== recorded) throw new TypeError("delivery intent id mismatch");
  exactIdRecord(bytes, () => encodeProjectDeliveryIntentV4(result));
  return result;
}

/** The stored root of an intent, as a WAL entry carries it: its id and the chunk ids it names. */
export function projectDeliveryIntentRootV4(
  value: ProjectDeliveryIntentV4,
): ProjectDeliveryIntentRootV4 {
  const stored = storedDeliveryIntentV4(value);
  const root = Object.freeze({
    intentId: value.intentId,
    chunkIds: Object.freeze([...new Set(stored.chunks.map((chunk) => chunk.id))]),
  });
  OWNED_DELIVERY_INTENT_ROOTS_V4.set(root, stored.root);
  return root;
}
/** Root bytes of a root this module built or decoded. */
export function encodeProjectDeliveryIntentRootV4(value: ProjectDeliveryIntentRootV4): Uint8Array {
  const bytes = OWNED_DELIVERY_INTENT_ROOTS_V4.get(value);
  if (bytes === undefined) throw new TypeError("delivery intent root was not built or decoded");
  return new Uint8Array(bytes);
}
/**
 * Decode stored root bytes without their chunks: the recorded id must hash the root, which names
 * every chunk id. {@link expandProjectDeliveryIntentRootV4} resolves the chunks and checks the rest.
 */
export function decodeProjectDeliveryIntentRootV4(bytes: Uint8Array): ProjectDeliveryIntentRootV4 {
  const chunkIds: `b3:${string}`[] = [];
  const { recorded } = readDeliveryRoot(bytes, (id) => {
    chunkIds.push(id);
    return [];
  });
  const reader = new CanonicalReader(bytes, "delivery intent");
  reader.readText("intentId");
  if (
    hashCanonicalId("pdi4_b3:", bytes.subarray(bytes.byteLength - reader.remaining())) !==
    requireCanonicalId("pdi4_b3:", recorded, "intentId")
  )
    throw new TypeError("delivery intent root does not hash to its id");
  const root = Object.freeze({
    intentId: recorded as ProjectDeliveryIntentIdV4,
    chunkIds: Object.freeze([...new Set(chunkIds)]),
  });
  OWNED_DELIVERY_INTENT_ROOTS_V4.set(root, Uint8Array.from(bytes));
  return root;
}
/** The intent a root names, its chunks resolved through `chunk` (see the decoder). */
export function expandProjectDeliveryIntentRootV4(
  root: ProjectDeliveryIntentRootV4,
  chunk: (id: `b3:${string}`) => Uint8Array | undefined,
): ProjectDeliveryIntentV4 {
  const intent = decodeProjectDeliveryIntentV4(encodeProjectDeliveryIntentRootV4(root), chunk);
  if (intent.intentId !== root.intentId) throw new TypeError("delivery intent id mismatch");
  return intent;
}

/**
 * A self-contained form: the root followed by every chunk it names, for a carrier outside
 * accepted history (the portable eject manifest).
 */
export function encodeProjectDeliveryIntentBundleV4(value: ProjectDeliveryIntentV4): Uint8Array {
  const chunks = projectDeliveryIntentChunksV4(value);
  return concatBytes([
    lengthPrefixedText(DELIVERY_INTENT_BUNDLE_DOMAIN_V4),
    lengthPrefixedBytes(encodeProjectDeliveryIntentV4(value)),
    uvarint(chunks.length),
    ...chunks.map((chunk) => lengthPrefixedBytes(chunk.bytes)),
  ]);
}
export function decodeProjectDeliveryIntentBundleV4(bytes: Uint8Array): ProjectDeliveryIntentV4 {
  const r = new CanonicalReader(bytes, "delivery intent bundle");
  if (r.readText("domain") !== DELIVERY_INTENT_BUNDLE_DOMAIN_V4)
    throw new TypeError("invalid delivery intent bundle domain");
  const root = r.readBytes("root");
  const chunks = new Map<string, Uint8Array>();
  const count = r.readUvarint("chunkCount", bytes.byteLength);
  for (let index = 0; index < count; index += 1) {
    const chunk = r.readBytes(`chunk.${index}`);
    chunks.set(hashCanonicalId("b3:", chunk), chunk);
  }
  r.finish();
  const result = decodeProjectDeliveryIntentV4(root, (id) => chunks.get(id));
  exactIdRecord(bytes, () => encodeProjectDeliveryIntentBundleV4(result));
  return result;
}
export async function validateProjectDeliveryIntentV4(
  value: ProjectDeliveryIntentV4,
  occurrenceProjection: ProspectiveAcceptedOccurrenceProjectionV2,
  styleState: {
    readonly acceptedStyleStateId: `ass1_b3:${string}`;
    readonly artifactId: `b3:${string}`;
  } | null,
  populations?:
    | {
        readonly source: ProjectSourceTreeV1;
        readonly assets: readonly Omit<ProjectAssetTreeLeafV1, "kind" | "id">[];
      }
    | {
        readonly verifyAcknowledgement: (
          acknowledgement: import("./project-preparation-foundation.js").ProjectContentAcknowledgementV2,
        ) => Promise<void>;
      },
): Promise<ProjectDeliveryIntentV4> {
  const intent = admitProjectDeliveryIntentV4(value);
  if (
    !sameBytes(
      encodeFinalProjectHeadRefV2(intent.head),
      encodeFinalProjectHeadRefV2(occurrenceProjection.head),
    ) ||
    intent.sourceManifestId !== occurrenceProjection.sourceManifestId ||
    intent.projectAssetManifestId !== occurrenceProjection.projectAssetManifestId ||
    intent.normalizedProjectRevisionId !== occurrenceProjection.normalizedProjectRevisionId ||
    intent.sourceTarget.acceptedRevisionId !== occurrenceProjection.acceptedRevisionId ||
    !sameBytes(
      encodeFinalProjectHeadRefV2(intent.sourceTarget.head),
      encodeFinalProjectHeadRefV2(occurrenceProjection.head),
    ) ||
    (intent.style === undefined) !== (styleState === null) ||
    (intent.style !== undefined &&
      styleState !== null &&
      (intent.style.acceptedStyleStateId !== styleState.acceptedStyleStateId ||
        intent.style.styleArtifactId !== styleState.artifactId))
  )
    throw new TypeError("delivery intent cross-reference mismatch");
  if (intent.content.kind === "already-synchronized") {
    if (populations === undefined)
      throw new TypeError("delivery acknowledgement requires complete populations");
    const ack = intent.content.acknowledgement;
    if (!sameBytes(encodeFinalProjectHeadRefV2(ack.head), encodeFinalProjectHeadRefV2(intent.head)))
      throw new TypeError("delivery acknowledgement content mismatch");
    if ("verifyAcknowledgement" in populations) {
      await populations.verifyAcknowledgement(ack);
    } else {
      await verifyProjectSourceClosure(populations.source);
      const assetTree = buildProjectAssetTreeV1(populations.assets);
      const assetManifest = projectAssetManifestV1({
        revision: 1,
        assetCount: populations.assets.length,
        totalByteLength: populations.assets.reduce((n, asset) => n + asset.byteLength, 0),
        root: assetTree.root === null ? null : projectAssetRootIdV1(assetTree.root),
      });
      if (
        populations.source.manifest.manifestId !== intent.sourceManifestId ||
        assetManifest.manifestId !== intent.projectAssetManifestId ||
        ack.sources.length !== populations.source.source.files.length ||
        ack.assets.length !== populations.assets.length
      )
        throw new TypeError("delivery acknowledgement content mismatch");
      for (let index = 0; index < ack.sources.length; index += 1) {
        const acknowledged = ack.sources[index]!;
        const source = populations.source.source.files[index]!;
        if (
          acknowledged.canonicalPath !== source.path ||
          acknowledged.contentHash !== (await sourceContentHash(source.bytes))
        )
          throw new TypeError("delivery acknowledgement source mismatch");
      }
      const expectedAssets = [...populations.assets]
        .map(assetRef)
        .sort((left, right) => compareText(left.path, right.path));
      for (let index = 0; index < ack.assets.length; index += 1) {
        const acknowledged = ack.assets[index]!;
        const expected = expectedAssets[index]!;
        if (
          acknowledged.path !== expected.path ||
          acknowledged.contentId !== expected.contentId ||
          acknowledged.byteLength !== expected.byteLength ||
          acknowledged.mimeType !== expected.mimeType
        )
          throw new TypeError("delivery acknowledgement asset mismatch");
      }
    }
  }
  return intent;
}

export const acceptedProjectRevisionIdV2 = canonicalAcceptedProjectRevisionIdV2;

const canonicalWitnessIds = <Prefix extends "aslw1_b3:">(
  value: unknown,
  prefix: Prefix,
  field: string,
): readonly `${Prefix}${string}`[] => {
  const ids = denseArray(value, field).map((item) => requireCanonicalId(prefix, item, field));
  const sorted = [...ids].sort(compareText);
  if (ids.some((item, index) => item !== sorted[index]) || new Set(ids).size !== ids.length) {
    throw new TypeError(`${field} must be strictly sorted and unique`);
  }
  return Object.freeze(ids);
};

export function acceptedAuthoredSiteRootsV1(
  value: AcceptedAuthoredSiteRootsV1,
  opening?: boolean,
): AcceptedAuthoredSiteRootsV1 {
  const row = exactRecord(
    value,
    "accepted authored-site roots",
    ["rosterId", "lineageWitnessIds"],
    ["correspondenceId"],
  );
  const correspondenceId =
    row.correspondenceId === undefined
      ? undefined
      : requireCanonicalId("pci1_b3:", row.correspondenceId, "correspondenceId");
  const lineageWitnessIds = canonicalWitnessIds(
    row.lineageWitnessIds,
    "aslw1_b3:",
    "lineageWitnessIds",
  );
  if (opening === true && (correspondenceId !== undefined || lineageWitnessIds.length !== 0)) {
    throw new TypeError("opening authored-site roots cannot retain transition evidence");
  }
  if (opening === false && correspondenceId === undefined) {
    throw new TypeError("successor authored-site roots require correspondence");
  }
  return Object.freeze({
    rosterId: requireCanonicalId("b3:", row.rosterId, "rosterId"),
    ...(correspondenceId === undefined ? {} : { correspondenceId }),
    lineageWitnessIds,
  });
}

export function encodeAcceptedAuthoredSiteRootsV1(value: AcceptedAuthoredSiteRootsV1): Uint8Array {
  const roots = acceptedAuthoredSiteRootsV1(value);
  return concatBytes([
    lengthPrefixedText(roots.rosterId),
    roots.correspondenceId === undefined
      ? uvarint(0)
      : concatBytes([uvarint(1), lengthPrefixedText(roots.correspondenceId)]),
    uvarint(roots.lineageWitnessIds.length),
    ...roots.lineageWitnessIds.map(lengthPrefixedText),
  ]);
}

export function decodeAcceptedAuthoredSiteRootsV1(bytes: Uint8Array): AcceptedAuthoredSiteRootsV1 {
  const reader = new CanonicalReader(bytes, "accepted authored-site roots");
  const rosterId = reader.readText("rosterId") as `b3:${string}`;
  const correspondenceId = readOptional(
    reader,
    "correspondence",
    () => reader.readText("correspondenceId") as `pci1_b3:${string}`,
  );
  const lineageWitnessIds = Array.from(
    { length: reader.readUvarint("lineageWitnessIds.count", 65_536) },
    (_, index) => reader.readText(`lineageWitnessIds.${index}`) as `aslw1_b3:${string}`,
  );
  reader.finish();
  const result = acceptedAuthoredSiteRootsV1({
    rosterId,
    ...(correspondenceId === undefined ? {} : { correspondenceId }),
    lineageWitnessIds,
  });
  exactIdRecord(bytes, () => encodeAcceptedAuthoredSiteRootsV1(result));
  return result;
}

function recordPayload(value: AcceptedProjectRevisionV3): Uint8Array {
  const row = exactRecord(
    value,
    "accepted project record",
    [
      "revision",
      "acceptedRevisionId",
      "acceptedRecordId",
      "admissionConfiguration",
      "head",
      "sourceManifestId",
      "projectAssetManifestId",
      "derivedManifestId",
      "normalizedProjectRevisionId",
      "derivationAuthority",
      "admission",
      "authoredSites",
      "clientArtifactAuthorityId",
      "serverArtifactAuthorityId",
    ],
    ["ecosystem", "styleRoot", "deliveryIntentId"],
  );
  if (row.revision !== 3) throw new TypeError("accepted record revision must be 3");
  const head = decodeHead(encodeFinalProjectHeadRefV2(row.head));
  const authoredSites = acceptedAuthoredSiteRootsV1(
    row.authoredSites as AcceptedAuthoredSiteRootsV1,
    head.seq === 0,
  );
  const normalized = requireCanonicalId(
    "npr2_b3:",
    row.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  if (head.projectId !== normalized) throw new TypeError("accepted head project mismatch");
  const sourceManifestId = requireCanonicalId("sm1_b3:", row.sourceManifestId, "sourceManifestId");
  const projectAssetManifestId = requireCanonicalId(
    "pam1_b3:",
    row.projectAssetManifestId,
    "projectAssetManifestId",
  );
  const derivation = exactRecord(row.derivationAuthority, "derivation authority", [
    "kind",
    "derivationContextId",
  ]);
  if (derivation.kind !== "derivation-context")
    throw new TypeError("invalid derivation authority arm");
  const styleRoot =
    row.styleRoot === undefined
      ? undefined
      : exactRecord(row.styleRoot, "style root", ["kind", "acceptedStyleStateId"]);
  if (styleRoot !== undefined && styleRoot.kind !== "accepted-style-state")
    throw new TypeError("invalid style root arm");
  const acceptedRevisionId = requireCanonicalId(
    "apr2_b3:",
    row.acceptedRevisionId,
    "acceptedRevisionId",
  );
  if (
    acceptedProjectRevisionIdV2({
      head,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: normalized,
    }) !== acceptedRevisionId
  )
    throw new TypeError("accepted revision id mismatch");
  return concatBytes([
    lengthPrefixedText("accepted-project-record-v6"),
    uvarint(3),
    lengthPrefixedBytes(encodeAdmissionConfigurationV1(row.admissionConfiguration)),
    lengthPrefixedText(acceptedRevisionId),
    lengthPrefixedBytes(encodeFinalProjectHeadRefV2(head)),
    lengthPrefixedText(sourceManifestId),
    lengthPrefixedText(projectAssetManifestId),
    lengthPrefixedText(requireCanonicalId("dm2_b3:", row.derivedManifestId, "derivedManifestId")),
    lengthPrefixedText(normalized),
    uvarint(0),
    lengthPrefixedText(
      requireCanonicalId("dc1_b3:", derivation.derivationContextId, "derivationContextId"),
    ),
    lengthPrefixedBytes(encodeAcceptedAdmissionProofV3(row.admission as AcceptedAdmissionProofV3)),
    lengthPrefixedBytes(encodeAcceptedAuthoredSiteRootsV1(authoredSites)),
    row.ecosystem === undefined
      ? uvarint(0)
      : concatBytes([
          uvarint(1),
          lengthPrefixedBytes(encodeEcosystemCandidateIdentityV1(row.ecosystem)),
        ]),
    lengthPrefixedText(
      requireCanonicalId("b3:", row.clientArtifactAuthorityId, "clientArtifactAuthorityId"),
    ),
    lengthPrefixedText(
      requireCanonicalId("b3:", row.serverArtifactAuthorityId, "serverArtifactAuthorityId"),
    ),
    styleRoot === undefined
      ? uvarint(0)
      : concatBytes([
          uvarint(1),
          lengthPrefixedText(
            requireCanonicalId("ass1_b3:", styleRoot.acceptedStyleStateId, "acceptedStyleStateId"),
          ),
        ]),
    row.deliveryIntentId === undefined
      ? uvarint(0)
      : concatBytes([
          uvarint(1),
          lengthPrefixedText(
            requireCanonicalId("pdi4_b3:", row.deliveryIntentId, "deliveryIntentId"),
          ),
        ]),
  ]);
}
/**
 * The artifact authority ids of one prepared owner set: what the accepted record stores, what a
 * snapshot restore requires its restored owners to reproduce.
 */
export function acceptedArtifactAuthorityIdsV1(owners: {
  readonly client: { readonly artifactAuthorityId: `b3:${string}` };
  readonly server: { readonly artifactAuthorityId: `b3:${string}` };
}): AcceptedArtifactAuthorityIdsV1 {
  return Object.freeze({
    clientArtifactAuthorityId: requireCanonicalId(
      "b3:",
      owners.client.artifactAuthorityId,
      "clientArtifactAuthorityId",
    ),
    serverArtifactAuthorityId: requireCanonicalId(
      "b3:",
      owners.server.artifactAuthorityId,
      "serverArtifactAuthorityId",
    ),
  });
}
/**
 * Records `acceptedProjectRevisionV3` built, with the payload their id hashes. Every part is deeply
 * frozen at construction (canonical admission configuration, decoded head, rebuilt admission proof,
 * authored-site roots, ecosystem identity, style root), so the id stays bound and encoding
 * reuses the payload instead of re-validating and re-deriving `apr2`.
 */
const ACCEPTED_RECORD_PAYLOADS_V3 = new WeakMap<object, Uint8Array>();
export function acceptedProjectRevisionV3(
  input: Omit<AcceptedProjectRevisionV3, "acceptedRecordId">,
): AcceptedProjectRevisionV3 {
  if (ACCEPTED_RECORD_PAYLOADS_V3.has(input)) return input as AcceptedProjectRevisionV3;
  const draft = { ...input, acceptedRecordId: "aprr3_b3:" } as AcceptedProjectRevisionV3;
  const payload = recordPayload(draft);
  const acceptedRecordId = hashCanonicalId("aprr3_b3:", payload) as `aprr3_b3:${string}`;
  const record: AcceptedProjectRevisionV3 = Object.freeze({
    revision: 3,
    admissionConfiguration: canonicalAdmissionConfigurationV1(input.admissionConfiguration),
    acceptedRevisionId: requireCanonicalId(
      "apr2_b3:",
      input.acceptedRevisionId,
      "acceptedRevisionId",
    ),
    acceptedRecordId,
    head: decodeHead(encodeFinalProjectHeadRefV2(input.head)),
    sourceManifestId: requireCanonicalId("sm1_b3:", input.sourceManifestId, "sourceManifestId"),
    projectAssetManifestId: requireCanonicalId(
      "pam1_b3:",
      input.projectAssetManifestId,
      "projectAssetManifestId",
    ),
    derivedManifestId: requireCanonicalId("dm2_b3:", input.derivedManifestId, "derivedManifestId"),
    normalizedProjectRevisionId: requireCanonicalId(
      "npr2_b3:",
      input.normalizedProjectRevisionId,
      "normalizedProjectRevisionId",
    ),
    derivationAuthority: Object.freeze({
      kind: "derivation-context" as const,
      derivationContextId: requireCanonicalId(
        "dc1_b3:",
        input.derivationAuthority.derivationContextId,
        "derivationContextId",
      ),
    }),
    admission: decodeAcceptedAdmissionProofV3(encodeAcceptedAdmissionProofV3(input.admission)),
    authoredSites: acceptedAuthoredSiteRootsV1(input.authoredSites, input.head.seq === 0),
    ...(input.ecosystem === undefined ? {} : { ecosystem: ecosystem(input.ecosystem) }),
    clientArtifactAuthorityId: requireCanonicalId(
      "b3:",
      input.clientArtifactAuthorityId,
      "clientArtifactAuthorityId",
    ),
    serverArtifactAuthorityId: requireCanonicalId(
      "b3:",
      input.serverArtifactAuthorityId,
      "serverArtifactAuthorityId",
    ),
    ...(input.styleRoot === undefined
      ? {}
      : {
          styleRoot: Object.freeze({
            kind: "accepted-style-state" as const,
            acceptedStyleStateId: requireCanonicalId(
              "ass1_b3:",
              input.styleRoot.acceptedStyleStateId,
              "acceptedStyleStateId",
            ),
          }),
        }),
    ...(input.deliveryIntentId === undefined
      ? {}
      : {
          deliveryIntentId: requireCanonicalId(
            "pdi4_b3:",
            input.deliveryIntentId,
            "deliveryIntentId",
          ),
        }),
  });
  ACCEPTED_RECORD_PAYLOADS_V3.set(record, payload);
  return record;
}
export function encodeAcceptedProjectRevisionV3(value: AcceptedProjectRevisionV3): Uint8Array {
  const built = ACCEPTED_RECORD_PAYLOADS_V3.get(value);
  if (built !== undefined) return concatBytes([lengthPrefixedText(value.acceptedRecordId), built]);
  const canonical = acceptedProjectRevisionV3(value);
  if (canonical.acceptedRecordId !== value.acceptedRecordId)
    throw new TypeError("accepted record id mismatch");
  return concatBytes([lengthPrefixedText(value.acceptedRecordId), recordPayload(canonical)]);
}
export function decodeAcceptedProjectRevisionV3(bytes: Uint8Array): AcceptedProjectRevisionV3 {
  const r = new CanonicalReader(bytes, "accepted project record");
  const recorded = r.readText("acceptedRecordId");
  if (r.readText("domain") !== "accepted-project-record-v6" || r.readUvarint("revision", 3) !== 3)
    throw new TypeError("invalid accepted record domain");
  const admissionConfiguration = decodeAdmissionConfigurationV1(
    r.readBytes("admissionConfiguration"),
  );
  const acceptedRevisionId = r.readText("acceptedRevisionId");
  const head = decodeHead(r.readBytes("head"));
  const sourceManifestId = r.readText("sourceManifestId");
  const projectAssetManifestId = r.readText("projectAssetManifestId");
  const derivedManifestId = r.readText("derivedManifestId");
  const normalizedProjectRevisionId = r.readText("normalizedProjectRevisionId");
  if (r.readUvarint("derivation.arm", 0) !== 0)
    throw new TypeError("invalid derivation authority arm");
  const derivationContextId = r.readText("derivationContextId");
  const admission = decodeAcceptedAdmissionProofV3(r.readBytes("admission"));
  const authoredSites = decodeAcceptedAuthoredSiteRootsV1(r.readBytes("authoredSites"));
  const ecosystemValue = readOptional(r, "ecosystem", () =>
    decodeEcosystemCandidateIdentityV1(r.readBytes("ecosystem.value")),
  );
  const clientArtifactAuthorityId = r.readText("clientArtifactAuthorityId") as `b3:${string}`;
  const serverArtifactAuthorityId = r.readText("serverArtifactAuthorityId") as `b3:${string}`;
  const acceptedStyleStateId = readOptional(r, "style", () => r.readText("acceptedStyleStateId"));
  const deliveryIntentId = readOptional(r, "delivery", () => r.readText("deliveryIntentId"));
  r.finish();
  const result = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration,
    acceptedRevisionId: acceptedRevisionId as `apr2_b3:${string}`,
    head,
    sourceManifestId: sourceManifestId as `sm1_b3:${string}`,
    projectAssetManifestId: projectAssetManifestId as `pam1_b3:${string}`,
    derivedManifestId: derivedManifestId as `dm2_b3:${string}`,
    normalizedProjectRevisionId: normalizedProjectRevisionId as `npr2_b3:${string}`,
    derivationAuthority: {
      kind: "derivation-context",
      derivationContextId: derivationContextId as `dc1_b3:${string}`,
    },
    admission,
    authoredSites,
    ...(ecosystemValue === undefined ? {} : { ecosystem: ecosystemValue }),
    clientArtifactAuthorityId,
    serverArtifactAuthorityId,
    ...(acceptedStyleStateId === undefined
      ? {}
      : {
          styleRoot: {
            kind: "accepted-style-state" as const,
            acceptedStyleStateId: acceptedStyleStateId as `ass1_b3:${string}`,
          },
        }),
    ...(deliveryIntentId === undefined
      ? {}
      : { deliveryIntentId: deliveryIntentId as `pdi4_b3:${string}` }),
  });
  if (result.acceptedRecordId !== recorded) throw new TypeError("accepted record id mismatch");
  exactIdRecord(bytes, () => encodeAcceptedProjectRevisionV3(result));
  return result;
}
/** Checks a record against the assessment it is committed with. */
export function validateAcceptedProjectRevisionV3(
  value: AcceptedProjectRevisionV3,
  assessment: AdmissionAssessmentV2,
): AcceptedProjectRevisionV3 {
  const record = acceptedProjectRevisionV3(value);
  validateAcceptedAdmissionProofV3(record.admission, assessment);
  if (
    assessment.occurrence.acceptedRevisionId !== record.acceptedRevisionId ||
    !sameBytes(
      encodeFinalProjectHeadRefV2(assessment.occurrence.head),
      encodeFinalProjectHeadRefV2(record.head),
    )
  )
    throw new TypeError("accepted record cross-reference mismatch");
  return record;
}

/** Actual-operation counters: callers increment on every visit, including repeated and unchanged entries. */
export function zeroGateWorkReport(): import("./project-revision-values.js").GateWorkReport {
  return Object.freeze({ policyFactRowsRead: 0 });
}
