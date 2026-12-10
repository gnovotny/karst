import { canonicalBytewiseCompare } from "@karst/nf-transform";
import type { ComponentResultTarget, VerdictInput } from "@karst/ts-checker";

interface ComponentSourceSpan {
  readonly start: number;
  readonly end: number;
}

export interface ComponentResultProjectionProject {
  readonly files: readonly {
    readonly path: string;
    readonly module: {
      readonly source: string;
      readonly componentNodes: ReadonlyMap<string, unknown>;
      readonly componentSpans: ReadonlyMap<string, ComponentSourceSpan>;
    };
  }[];
}

export type ComponentResultProjectionFailure =
  | "duplicate-file"
  | "duplicate-target"
  | "missing-source-span"
  | "source-span-mismatch";

export class ComponentResultProjectionError extends Error {
  readonly code = "KST_TYPE_CHECKER_FAILED" as const;
  readonly fault = "system" as const;
  readonly repair = Object.freeze({
    id: "fix-verdict-lane-config" as const,
    params: Object.freeze({ tsCode: 0 }),
  });

  constructor(
    readonly reason: ComponentResultProjectionFailure,
    detail: string,
  ) {
    super(
      `KST_TYPE_CHECKER_FAILED: component result verdict projection failed (${reason}): ${detail}`,
    );
    this.name = "ComponentResultProjectionError";
    Object.freeze(this);
  }
}

function projectionFault(reason: ComponentResultProjectionFailure, detail: string): never {
  throw new ComponentResultProjectionError(reason, detail);
}

function validSpan(span: ComponentSourceSpan, sourceLength: number): boolean {
  return (
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end) &&
    span.start >= 0 &&
    span.start < span.end &&
    span.end <= sourceLength
  );
}

/**
 * Project the one normalized component population onto the verdict input.
 * Component membership comes only from `componentNodes`; `componentSpans`
 * supplies source attribution and must be an exact-name bijection with it.
 */
export function componentResultVerdictInput(
  project: ComponentResultProjectionProject,
): VerdictInput {
  const files: Record<string, string> = {};
  const componentTargets: ComponentResultTarget[] = [];
  const targetKeys = new Set<string>();

  const orderedFiles = [...project.files].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  for (const { path, module } of orderedFiles) {
    const duplicateFile = Object.hasOwn(files, path);
    for (const name of module.componentNodes.keys()) {
      const span = module.componentSpans.get(name);
      if (span === undefined) {
        projectionFault(
          "missing-source-span",
          `normalized component ${JSON.stringify([path, name])} has no source span`,
        );
      }
      if (!validSpan(span, module.source.length)) {
        projectionFault(
          "source-span-mismatch",
          `normalized component ${JSON.stringify([path, name])} has an invalid source span`,
        );
      }
      const targetKey = JSON.stringify([path, name]);
      if (targetKeys.has(targetKey)) {
        projectionFault("duplicate-target", `component target ${targetKey} occurs more than once`);
      }
      targetKeys.add(targetKey);
      componentTargets.push(
        Object.freeze({
          path,
          name,
          declarationStart: span.start,
        }),
      );
    }
    for (const name of module.componentSpans.keys()) {
      if (!module.componentNodes.has(name)) {
        projectionFault(
          "source-span-mismatch",
          `source span ${JSON.stringify([path, name])} has no normalized component`,
        );
      }
    }
    if (duplicateFile) {
      projectionFault(
        "duplicate-file",
        `project contains path ${JSON.stringify(path)} more than once`,
      );
    }
    files[path] = module.source;
  }

  componentTargets.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.path, right.path) ||
      canonicalBytewiseCompare(left.name, right.name),
  );
  return Object.freeze({
    files: Object.freeze(files),
    componentTargets: Object.freeze(componentTargets),
  });
}
