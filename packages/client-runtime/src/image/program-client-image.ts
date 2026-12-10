/**
 * The installed client image as the program client binding sees it
 * (`@karst/client-runtime/program-client-binding`). A minimal
 * read accessor over this runtime's store registry; it grants no write and
 * exposes no registry internals.
 *
 * An application export is a registry slot of the one cold module:
 *
 * - a component declaration owns its entry slot `path#Name`, whose body a
 *   patch swaps in place under the same slot component;
 * - every other module-level binding (functions, constants, `let`, signal
 *   pairs) is a key of its file's module-scope record, slot
 *   `path#<module-scope>`, spelled `moduleScopeBindingName(path, name)`. A
 *   `let` key is a getter, so a read of the current record is live.
 *
 * The two key spaces are disjoint by construction, so at most one matches.
 * A resolution names its slot, which a successor reveal's changed slot set is
 * compared with.
 */
import type {
  ProgramClientExportResolution,
  ProgramClientHostDiagnostic,
  ProgramClientImagePort,
} from "../program-client-binding";
import type { SlotId } from "@karst/atlas";

import { prepareProgramLibraries } from "./client-libraries";
import { moduleScopeBindingName, moduleScopeSlot } from "../image-shared/module-scope-slot";
import {
  installedClientImage,
  onClientEnvironmentReplaced,
  onInstalledClientImageSuperseded,
} from "./boot";
import { ClientExecutionError } from "./faults";
import { interpretedAttachmentBaseOf } from "../application-client";
import type { ClientExecutionContext } from "./install";
import { registryForStore } from "./registry";

/** Resolve one application export of an installed store to its live slot. */
export function resolveClientImageExport(
  store: ClientExecutionContext,
  modulePath: string,
  exportName: string,
): ProgramClientExportResolution {
  const registry = registryForStore(store);
  if (!registry.hasModule(modulePath)) return Object.freeze({ status: "module-missing" as const });
  const entrySlot = `${modulePath}#${exportName}` as SlotId;
  if (registry.has(entrySlot)) {
    return Object.freeze({
      status: "entry" as const,
      value: store._$ref(entrySlot),
      slot: entrySlot,
    });
  }
  const scopeSlot = moduleScopeSlot(modulePath);
  if (!registry.has(scopeSlot)) return Object.freeze({ status: "export-missing" as const });
  const scope = store._$ref(scopeSlot)({}) as () => unknown;
  const key = moduleScopeBindingName(modulePath, exportName);
  const record = scope();
  if (
    typeof record !== "object" ||
    record === null ||
    !Object.prototype.hasOwnProperty.call(record, key)
  ) {
    return Object.freeze({ status: "export-missing" as const });
  }
  return Object.freeze({
    status: "scope" as const,
    read: () => (scope() as Record<string, unknown>)[key],
    slot: scopeSlot,
  });
}

/** This runtime's coded fault, so a program stop it caused reports its own code. */
export function clientHostDiagnostic(error: unknown): ProgramClientHostDiagnostic | undefined {
  if (!(error instanceof ClientExecutionError)) return undefined;
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    repair: Object.freeze({ id: error.repairId, params: Object.freeze({ ...error.params }) }),
  });
}

/** The production image port: this document's live installation and its supersession signal. */
export const installedClientImagePort: ProgramClientImagePort = Object.freeze({
  current: installedClientImage,
  prepareLibraries: prepareProgramLibraries,
  onSuperseded: onInstalledClientImageSuperseded,
  onEnvironmentReplaced: onClientEnvironmentReplaced,
  hostDiagnostic: clientHostDiagnostic,
  resolveExport: (installation: object, modulePath: string, exportName: string) =>
    resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
  interpretedAttachmentBase: (installation: object) => {
    const store = (installation as ClientExecutionContext)._$clientStore;
    return store === undefined ? undefined : interpretedAttachmentBaseOf(store);
  },
});
