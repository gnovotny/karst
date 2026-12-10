/** Eject diagnostics — portable eject target handling. */
type EjectCode = "KST_EJECT_TARGET_EXISTS";
type EjectV5Code =
  | "KST_EJECT_PATH_UNSAFE"
  | "KST_EJECT_PATH_COLLISION"
  | "KST_EJECT_INTEGRITY_FAILED"
  | "KST_EJECT_PROJECT_NOT_EXPORTABLE"
  | "KST_EJECT_CONFIGURATION_MISMATCH";

export interface EjectDiagnostic {
  readonly code: EjectCode;
  readonly message: string;
  /** Typed repair: select an absent output path; eject never merges, replaces or deletes an existing destination. */
  readonly repair: {
    readonly id: "clean-target";
    readonly params: { readonly path: string };
  };
  readonly path?: string;
}

export const diag5004 = (path: string): EjectDiagnostic => ({
  code: "KST_EJECT_TARGET_EXISTS",
  message: `eject target must be absent — ${path}`,
  repair: { id: "clean-target", params: { path } },
  path,
});

export interface EjectV5Diagnostic {
  readonly code: EjectV5Code;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: {
    readonly id:
      | "report-system-fault"
      | "fix-eject-path"
      | "disambiguate-eject-collision"
      | "restore-eject-identity"
      | "align-eject-configuration";
    readonly params: {
      readonly path?: string;
      readonly paths?: readonly string[];
      readonly identity?: string;
      readonly keys?: readonly string[];
      readonly recorded?: Readonly<Record<string, unknown>>;
    };
  };
}

export const diag3857 = (path: string): EjectV5Diagnostic => ({
  code: "KST_EJECT_PATH_UNSAFE",
  fault: "user",
  message: `eject path is not a portable logical path — ${path}`,
  repair: { id: "fix-eject-path", params: { path } },
});

export const diag3858 = (paths: readonly string[]): EjectV5Diagnostic => ({
  code: "KST_EJECT_PATH_COLLISION",
  fault: "user",
  message: `eject emit-path collision — ${paths.join(", ")}`,
  repair: { id: "disambiguate-eject-collision", params: { paths: Object.freeze([...paths]) } },
});

/** The accepted revision or the request cannot be exported as asked; `identity` names the condition. */
export const ejectNotExportable = (identity: string): EjectV5Diagnostic => ({
  code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
  fault: "user",
  message: `eject refused — ${identity}`,
  repair: { id: "restore-eject-identity", params: { identity } },
});

/** Karst's own export output or stored material disagrees with itself; no project edit repairs it. */
export const ejectIntegrityFault = (identity: string): EjectV5Diagnostic => ({
  code: "KST_EJECT_INTEGRITY_FAILED",
  fault: "system",
  message: `eject re-admit identity mismatch — ${identity}`,
  repair: { id: "report-system-fault", params: { identity } },
});

/** `recorded`: each differing `karst.config.json` setting and the revision's value; null when absent. */
export const diag5020 = (
  recorded: Readonly<Record<string, unknown>>,
  acceptedRevisionId: string,
): EjectV5Diagnostic => ({
  code: "KST_EJECT_CONFIGURATION_MISMATCH",
  fault: "user",
  message:
    `karst.config.json differs from the admission configuration of revision ${acceptedRevisionId} in ` +
    Object.entries(recorded)
      .map(
        ([setting, value]) =>
          `${setting} (recorded ${value === null ? "absent" : JSON.stringify(value)})`,
      )
      .join(", ") +
    "; nothing was written",
  repair: {
    id: "align-eject-configuration",
    params: {
      keys: Object.freeze(Object.keys(recorded)),
      recorded: Object.freeze({ ...recorded }),
    },
  },
});
