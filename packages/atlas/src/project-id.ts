declare const moduleProjectIdBrand: unique symbol;
declare const styledProjectIdBrand: unique symbol;
import { CANONICAL_DIGEST_HEX_LENGTH, isCanonicalId } from "@karst/crypto";

/** Identity of the canonical module set, excluding any stylesheet. */
export type ModuleProjectId = string & { readonly [moduleProjectIdBrand]: true };

/** Identity of the canonical module set together with its accepted stylesheet. */
export type StyledProjectId = string & { readonly [styledProjectIdBrand]: true };

export type ProjectIdErrorReason = "invalid-module-project-id" | "invalid-styled-project-id";

/** Coded refusal raised when untrusted text is not a canonical project-id shape. */
export class ProjectIdError extends Error {
  // Diagnostic debt: project-id rehydration needs its own malformed-identity code;
  // KST_INTERNAL_FAULT is the nearest existing internal-invariant refusal.
  readonly code = "KST_INTERNAL_FAULT" as const;
  readonly fault = "system" as const;
  readonly repair = Object.freeze({ id: "report-system-fault" as const });

  constructor(
    readonly reason: ProjectIdErrorReason,
    value: unknown,
  ) {
    super(
      `KST_INTERNAL_FAULT ${reason}: expected prj_ plus ${CANONICAL_DIGEST_HEX_LENGTH} lowercase hex digits, got ${typeof value}`,
    );
    this.name = "ProjectIdError";
  }
}

const PROJECT_ID_PATTERN = (value: unknown): value is string => isCanonicalId("prj_", value);

function isModuleProjectId(value: unknown): value is ModuleProjectId {
  return PROJECT_ID_PATTERN(value);
}

function isStyledProjectId(value: unknown): value is StyledProjectId {
  return PROJECT_ID_PATTERN(value);
}

/** The only way untrusted text enters the module-only project-id space. */
export function asModuleProjectId(value: unknown): ModuleProjectId {
  if (!isModuleProjectId(value)) {
    throw new ProjectIdError("invalid-module-project-id", value);
  }
  return value;
}

/** The only way untrusted text enters the stylesheet-bearing project-id space. */
export function asStyledProjectId(value: unknown): StyledProjectId {
  if (!isStyledProjectId(value)) {
    throw new ProjectIdError("invalid-styled-project-id", value);
  }
  return value;
}
