/**
 * An accepted revision as `ejectAcceptedProjectV2` reads it, built from sources without a gate:
 * the retained normal form is normalized in process. Tests of the export projection use it, and
 * the install proof uses it for a project the current gate refuses (mixed page/handler files).
 */
import { acceptedProjectRevisionV3, acceptedAdmissionProofV3 } from "@karst/authoring";
import type { AcceptedProjectHistoryReadOnlyLoadedRevision } from "@karst/authoring/accepted-project-history";
import { acceptedProjectRevisionIdV2 } from "@karst/atlas";
import type { AdmissionConfigurationV1 } from "@karst/nf-core";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";

import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../../authoring/src/project-revision-codecs.js";
import { NO_CATALOG_RECORDS_V1, type CatalogRecordResolverV1 } from "@karst/nf-core";

const id = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(32)}` as `${P}${string}`;

/**
 * Sources must be in canonical path order, as accepted material lists them; so must the accepted
 * dependency files (`package.json`, a lockfile, `.karst/vendor/`).
 */
export function acceptedRevisionFixture(
  sources: readonly { readonly path: string; readonly kind: string; readonly text: string }[],
  assets: readonly { readonly path: string; readonly bytes: Uint8Array }[] = [],
  admissionConfiguration: AdmissionConfigurationV1 = DEFAULT_ADMISSION_CONFIGURATION_V1,
  dependencies: readonly { readonly path: string; readonly bytes: Uint8Array }[] = [],
  /** The project store's records, which the sources' markers name. */
  catalogRecords: CatalogRecordResolverV1 = NO_CATALOG_RECORDS_V1,
): AcceptedProjectHistoryReadOnlyLoadedRevision {
  const head = {
    sessionId: "session:native",
    walEpoch: "epoch:native",
    seq: 3,
    projectId: id("npr2_b3:", "3"),
  };
  const sourceManifestId = id("sm1_b3:", "4");
  const projectAssetManifestId = id("pam1_b3:", "5");
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
    derivedManifestId: id("dm2_b3:", "6"),
    derivationAuthority: { kind: "derivation-context", derivationContextId: id("dc1_b3:", "7") },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", "8"),
      assessment: { kind: "admission-assessment", admissionAssessmentId: id("aa2_b3:", "9") },
    }),
    authoredSites: {
      rosterId: id("b3:", "a"),
      correspondenceId: id("pci1_b3:", "b"),
      lineageWitnessIds: [],
    },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  });
  // The retained normal form history keeps for the revision; export reads it, never recompiles.
  const material = {
    source: {
      revision: 1,
      files: sources.map((file) => ({
        path: file.path,
        kind: file.kind,
        bytes: new TextEncoder().encode(file.text),
      })),
      dependencies: dependencies.map((file) => ({
        path: file.path,
        kind: "dependency",
        bytes: file.bytes,
      })),
    },
    assets: { revision: 1, assets: [...assets] },
    get normalized() {
      const nf = normalizeProjectModulesSync(
        sources
          .filter((file) => file.kind === "module")
          .map((file) => ({ path: file.path, source: file.text })),
        {
          catalogRecords,
          admitsVehicleSpecifier: () => true,
          ...(admissionConfiguration.routing === undefined
            ? {}
            : { routing: admissionConfiguration.routing }),
        },
      );
      return {
        material: nf.files.map((file) => ({
          kind: "module",
          id: file.nf.id,
          bytes: encodeRetainedNfModule(file.nf),
        })),
        nodes: nf.files.map((file) => ({
          kind: "leaf",
          value: {
            kind: "module",
            path: file.path,
            nfId: file.nf.id,
            imports: valueImportRows(sources.find((row) => row.path === file.path)!.text),
            exports: [],
          },
        })),
      };
    },
    sidecars: [],
  };
  return { accepted, material } as unknown as AcceptedProjectHistoryReadOnlyLoadedRevision;
}

/**
 * The leaf's import rows for the source's value imports, one per binding, as admission derives them,
 * with the specifier standing in for the target's id.
 */
function valueImportRows(text: string) {
  return [...text.matchAll(/^import\s+(?!type\s)([^;]*?)\s+from\s+"([^"]+)"/gmu)].flatMap(
    ([, clause, specifier]) => {
      const resolution = {
        kind: specifier!.startsWith(".") ? "project-module" : "installed-module",
        targetId: specifier!,
      };
      // One row per binding, as admission records them: `default`, `*`, or the imported name.
      const named = /\{([^}]*)\}/u.exec(clause!)?.[1] ?? "";
      const head = clause!
        .replace(/\{[^}]*\}/u, "")
        .replace(/,/gu, " ")
        .trim();
      const bindings = [
        ...(head.startsWith("* as ")
          ? [{ imported: "*", local: head.slice(5).trim() }]
          : head.length > 0
            ? [{ imported: "default", local: head }]
            : []),
        ...named
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part.length > 0 && !part.startsWith("type "))
          .map((part) => {
            const [imported, local = imported] = part.split(/\s+as\s+/u);
            return { imported: imported!, local: local! };
          }),
      ];
      return bindings.map((binding) => ({ ...binding, specifier: specifier!, resolution }));
    },
  );
}
