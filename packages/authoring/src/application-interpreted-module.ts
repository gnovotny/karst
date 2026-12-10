/**
 * Application execution selection and the linked module it executes. The relaxed interpreter runs
 * an occurrence-lowered view of authored NF (each inline `"use server"` site becomes a generated
 * top-level server declaration), so the linked module's id differs from the authored one.
 * Publication, interpreted preparation and the gate's correspondence checks share these helpers.
 */
import { interpreterModuleView } from "@karst/client-compiler/session-compile";
import {
  resolveModuleExecutionSelection,
  type InterpreterExecutionDefaults,
  type NfDiagnostic,
  type NfQualificationReason,
} from "@karst/nf-core";
import {
  fileRouteHttpServingV1,
  type FileRouteHttpEntryStructureV1,
  type FileRouteHttpExecutorV1,
} from "@karst/nf-transform";

import type { InterpretedSelectionV1 } from "./interpreted-successor.js";
import { executionDirectivesOfModuleV1 } from "./nf-partition.js";
import type { DerivedProject } from "./project-derive.js";

type DerivedFile = DerivedProject["files"][number];

function selectionDiagnostic(reason: NfQualificationReason, modulePath: string): NfDiagnostic {
  return Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
    fault: "user" as const,
    reason,
    modulePath,
    repair: Object.freeze({
      id: "choose-supported-execution-profile",
      params: Object.freeze({ reason }),
    }),
  });
}

/** The application execution selection of one module: its directives and the project defaults. */
export function applicationInterpretedSelectionV1(
  module: Parameters<typeof executionDirectivesOfModuleV1>[0],
  path: string,
  defaults: InterpreterExecutionDefaults,
): InterpretedSelectionV1 {
  const directives = executionDirectivesOfModuleV1(module, path);
  if (directives.diagnostics.length > 0) return { ok: false, diagnostics: directives.diagnostics };
  const selected = resolveModuleExecutionSelection({
    directives: directives.directives,
    defaults,
    sourceOwner: "project",
  });
  if (!selected.ok) return { ok: false, diagnostics: [selectionDiagnostic(selected.reason, path)] };
  return {
    ok: true,
    client: selected.selection.client,
    server: selected.selection.server,
    profile: selected.selection.interpreterProfile,
  };
}

/**
 * The server executor HTTP serving reads (`fileRouteHttpServingV1`); undefined for a refused
 * directive. An HTTP entry runs on the server, so the client executor is irrelevant.
 */
export function httpExecutorOfV1(
  module: Parameters<typeof executionDirectivesOfModuleV1>[0],
  path: string,
  defaults: InterpreterExecutionDefaults,
): FileRouteHttpExecutorV1 | undefined {
  const selected = applicationInterpretedSelectionV1(module, path, defaults);
  if (!selected.ok) return undefined;
  return selected.server === "esm" ? "esm" : selected.profile;
}

/**
 * The HTTP entries the server NF record serves, and their route files: whole-module
 * server roots of the interpreted graph. Each entry is a relaxed route
 * file's own same-named method export, so being a route module is a fact of that module alone.
 * Cold publication and retained preparation read the same rows.
 */
export function interpretedHttpEntriesV1(
  entries: readonly FileRouteHttpEntryStructureV1[],
  executorAt: (path: string) => FileRouteHttpExecutorV1 | undefined,
): {
  readonly entries: readonly FileRouteHttpEntryStructureV1[];
  readonly files: ReadonlySet<string>;
} {
  const served = entries.filter(
    (entry) =>
      fileRouteHttpServingV1(entry.file, entry.method, entry.declaration, executorAt)?.kind ===
      "interpreter",
  );
  return Object.freeze({
    entries: Object.freeze(served),
    files: new Set(served.map((entry) => entry.file)),
  });
}

/** The same occurrence-preserving view for cold publication and retained preparation. */
export function applicationInterpretedModuleV1(
  file: DerivedFile,
  defaults: InterpreterExecutionDefaults,
) {
  const selected = applicationInterpretedSelectionV1(file.module.nf, file.path, defaults);
  if (!selected.ok) return file.module.nf; // The selection phase returns its coded diagnostics.
  return interpreterModuleView(
    { path: file.path, module: file.module.nf, imports: file.imports },
    { client: selected.client, interpreterProfile: selected.profile },
  );
}
