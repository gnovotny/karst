import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { asReleaseImageId, type ReleaseImageId } from "@karst/atlas";

import {
  programActivationRecordV1,
  programMaterialDriftV1,
  type ProgramActivationRecordV1,
  type ProgramRosterRowV1,
} from "../../src/program-activation-record.js";
import {
  assembleProgram,
  programIdOfMaterialV1,
  type ProgramAssemblyPorts,
  type ProgramMaterialV1,
  type ProgramProjection,
} from "../../src/program-assembly.js";
import type { ProgramDiagnostic } from "../../src/program-records.js";
import {
  createProgramBasesV1,
  type ProgramBasisAtResultV1,
  type ProgramBasisPortV1,
  type ProgramBasisV1,
} from "../../src/program-basis.js";

/**
 * A `programBasisAt` port for issuer tests: the revision's saved source assembled cold at the
 * occurrence (as the service does without a retained basis), memoized per (revision, occurrence).
 * `assemblies` counts the assemblies run.
 */
export function assemblingBasisPort(
  ports: Omit<ProgramAssemblyPorts, "history" | "appBasis">,
): ProgramBasisPortV1 & { readonly assemblies: () => number } {
  const bases = createProgramBasesV1({ readCatalogRecords: () => new Map() });
  const known = new Map<string, Promise<ProgramBasisAtResultV1>>();
  let assemblies = 0;
  return {
    assemblies: () => assemblies,
    programBasisAt({ revision, occurrence }) {
      const key = `${revision.revisionId}\0${occurrence.value.acceptedRevisionId}\0${JSON.stringify(revision.material)}`;
      let pending = known.get(key);
      if (pending === undefined) {
        pending = (async (): Promise<ProgramBasisAtResultV1> => {
          assemblies += 1;
          const { material } = revision;
          const selector = {
            acceptedRevisionId: occurrence.value.acceptedRevisionId,
            acceptedRecordId: occurrence.value.acceptedRecordId,
          };
          const assembled = await assembleProgram(
            {
              programId: programIdOfMaterialV1(material),
              files: material.modules.map(({ path, source }) => ({ path, source })),
              selector,
              programProfile: material.programProfile,
              ...(material.attachment === undefined || material.attachment === null
                ? {}
                : { attachment: material.attachment }),
              ...(material.catalogEvidence === undefined
                ? {}
                : { catalogEvidence: material.catalogEvidence }),
              basis: "missing",
            },
            {
              ...ports,
              history: { loadAcceptedRevision: async () => occurrence },
              appBasis: (loaded) => bases.appAt(loaded),
            },
          );
          if (assembled.ok) return { ok: true, basis: assembled.basis, reports: assembled.reports };
          const app = await bases.appAt(occurrence);
          return {
            ok: false,
            diagnostics: assembled.diagnostics,
            ...(app.ok ? { app: app.app } : {}),
          };
        })();
        known.set(key, pending);
      }
      return pending;
    },
  };
}

export type ProgramProjectionActivationV1 =
  | { readonly ok: true; readonly activation: ProgramActivationRecordV1 }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ProgramDiagnostic[];
      /** Set when the basis assembled but its material differs from the saved one (the issuers' `roster-changed`). */
      readonly drift?: { readonly row: ProgramRosterRowV1 | null };
    };

/**
 * What an issuer does before writing a message: the saved material's basis at the occurrence
 * (`ports.history` at `selector`), the drift check, and the activation record on `releaseImageId`.
 */
export async function activateProgramProjection(input: {
  readonly material: ProgramMaterialV1;
  readonly projection: ProgramProjection;
  readonly ports: ProgramAssemblyPorts;
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly releaseImageId?: ReleaseImageId;
  readonly revisionId?: `mpr1_b3:${string}`;
}): Promise<ProgramProjectionActivationV1> {
  const loaded = await input.ports.history.loadAcceptedRevision(input.selector);
  if (loaded.kind !== "loaded") throw new Error("activation occurrence did not load");
  const { history: _history, appBasis: _app, ...rest } = input.ports;
  const revisionId = input.revisionId ?? `mpr1_b3:${"c".repeat(32)}`;
  const at = await assemblingBasisPort(rest).programBasisAt({
    revision: { revisionId, material: input.material },
    occurrence: loaded,
  });
  if (!at.ok) return { ok: false, diagnostics: at.diagnostics };
  const drift = programMaterialDriftV1(input.material, at.basis.material, input.projection);
  if (drift !== undefined) return { ok: false, diagnostics: [], drift };
  return programActivationRecordV1({
    basis: at.basis,
    projection: input.projection,
    revisionId,
    releaseImageId: input.releaseImageId ?? asReleaseImageId(`b3:${"9".repeat(32)}`),
  });
}

/** A `programBasisAt` port answering with one saved basis: an issue at the selector the program was assembled at. */
export function savedBasis(basis: ProgramBasisV1): ProgramBasisPortV1 {
  return { programBasisAt: async () => ({ ok: true, basis, reports: [] }) };
}
