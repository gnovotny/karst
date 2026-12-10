/**
 * Environment reads at the gate. Both
 * refusals are facts of the complete current project, so preparation reads them from the fact
 * snapshot, cold and warm, before any owner compiles:
 *
 * - KST_STRICT_MODULE_READS_ENV: a strict-interpreted module reads `process` or `import.meta.env`. Strict code
 *   receives only injected capabilities and reads no environment variables, `PUBLIC_` included.
 * - KST_CLIENT_READS_PROCESS: other client code reads `process` (`clientProcessReferencesV1` defines client
 *   placement). The rule holds for every executor; for an interpreted client module it comes
 *   before the interpreter's KST_EXECUTION_PROFILE_UNSUPPORTED `unknown-global`.
 */
import type { DeclIndex } from "@karst/nf-core";
import {
  clientProcessReferencesV1,
  importMetaEnvReferencesV1,
  processReferencesV1,
} from "@karst/nf-transform";

import { applicationInterpretedSelectionV1 } from "./application-interpreted-module.js";
import type { ColdFactDiagnostic, ColdFactSnapshot } from "./project-revision-preparer.js";

function site(declaration: string | undefined): string {
  return declaration === undefined ? "at module scope" : `in ${declaration}`;
}

function diagnostic(
  code: "KST_CLIENT_READS_PROCESS" | "KST_STRICT_MODULE_READS_ENV",
  modulePath: string,
  form: string,
  declaration: string | undefined,
  message: string,
): ColdFactDiagnostic {
  return Object.freeze({
    code,
    fault: "user" as const,
    message: `${code}: ${message}`,
    file: modulePath,
    repair: Object.freeze({
      id:
        code === "KST_CLIENT_READS_PROCESS"
          ? "move-process-read"
          : "remove-strict-environment-read",
      params: Object.freeze({
        modulePath,
        form,
        ...(declaration === undefined ? {} : { declaration }),
      }),
    }),
  });
}

/**
 * The environment-read refusals of `facts`, one per module, strict modules first; undefined when
 * there is none. `declarationIndex` is the complete project's, read only to place a reference in a
 * top-level function of a client module.
 */
export function environmentReadRefusalV1(
  facts: ColdFactSnapshot,
  declarationIndex: () => DeclIndex,
): readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]] | undefined {
  const files = facts.derived.files;
  const environmentRead = (file: (typeof files)[number]) =>
    processReferencesV1(file.module.nf)[0] ?? importMetaEnvReferencesV1(file.module.nf)[0];
  if (!files.some((file) => environmentRead(file) !== undefined)) return undefined;
  const diagnostics: ColdFactDiagnostic[] = [];
  const strict = new Set<string>();
  for (const file of files) {
    const reference = environmentRead(file);
    if (reference === undefined) continue;
    // A refused directive keeps its own diagnostic.
    const selected = applicationInterpretedSelectionV1(
      file.module.nf,
      file.path,
      facts.admissionConfiguration,
    );
    if (
      !selected.ok ||
      selected.profile !== "strict" ||
      (selected.client !== "interpreter" && selected.server !== "interpreter")
    )
      continue;
    strict.add(file.path);
    diagnostics.push(
      diagnostic(
        "KST_STRICT_MODULE_READS_ENV",
        file.path,
        reference.form,
        reference.declaration,
        `${file.path} is strict-interpreted and reads ${reference.form} ${site(reference.declaration)}; ` +
          "strict code reads no environment variables. Read them in compiled or relaxed-interpreted " +
          "server code, or pass the value in as an argument",
      ),
    );
  }
  const client = clientProcessReferencesV1(
    files.map((file) => ({ path: file.path, module: file.module.nf, imports: file.imports })),
    declarationIndex,
    facts.admissionConfiguration.routing,
  );
  for (const row of client) {
    if (strict.has(row.modulePath)) continue;
    diagnostics.push(
      diagnostic(
        "KST_CLIENT_READS_PROCESS",
        row.modulePath,
        row.form,
        row.declaration,
        `${row.modulePath} reads ${row.form} ${site(row.declaration)}, which runs as client code; client ` +
          "code has no process. Read a public value as import.meta.env.PUBLIC_NAME, and move secret reads " +
          'into a "use server" function or an HTTP handler',
      ),
    );
  }
  return diagnostics.length === 0
    ? undefined
    : (diagnostics as [ColdFactDiagnostic, ...ColdFactDiagnostic[]]);
}
