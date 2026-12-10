import {
  DEFAULT_CLIENT_ENTRY_MODULE,
  isFileRouteModulePathV1,
  selectClientEntryV1,
  type ClientEntryCandidateV1,
  type ClientEntryRungV1,
  type NormProject,
} from "@karst/nf-transform";
import {
  declarationLocalName,
  moduleStatements,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import type { SlotId } from "@karst/atlas";

import {
  ClientAmbiguousClientEntryError,
  ClientInvalidDefaultClientEntryError,
  ClientMissingClientEntryError,
} from "./contracts";

export type ClientEntryRung = ClientEntryRungV1;

export interface ClientEntryResolution {
  readonly slot: SlotId;
  readonly rung: ClientEntryRung;
}

const slotOf = (item: ClientEntryCandidateV1): SlotId =>
  `${item.path}#${declarationLocalName(item.declaration) ?? item.declaration.kind}` as SlotId;

/**
 * The client entry `selectClientEntryV1` (@karst/nf-transform) selects, as a slot. Several candidates on
 * the deciding rung, a default export that is not a component, or none throw here. With file pages
 * the route directory's modules are pages, never the entry, so they are
 * skipped; otherwise a page component could decide a fallback rung. An absent `preferredModule`
 * is the default entry module.
 */
export function resolveClientEntry(
  project: NormProject,
  preferredModule: string | undefined,
  /** The admission configuration's `routing`; every caller states it. */
  routing: RoutingConfigurationV1 | undefined,
): ClientEntryResolution {
  const files =
    routing?.pages === "files"
      ? project.files.filter((file) => !isFileRouteModulePathV1(routing, file.path))
      : project.files;
  const entryModule = preferredModule ?? DEFAULT_CLIENT_ENTRY_MODULE;
  const selection = selectClientEntryV1(
    files.map((file) => ({ path: file.path, statements: moduleStatements(file.nf) })),
    entryModule,
  );
  switch (selection.kind) {
    case "entry":
      return { slot: slotOf(selection.candidate), rung: selection.rung };
    case "ambiguous":
      throw new ClientAmbiguousClientEntryError(
        selection.candidates.map(slotOf),
        selection.rung,
        entryModule,
      );
    case "invalid-default":
      throw new ClientInvalidDefaultClientEntryError(
        selection.candidates.map(slotOf),
        selection.rung,
      );
    case "none":
      throw new ClientMissingClientEntryError();
  }
}
