import { EffectsRejectError } from "@karst/nf-effects";

import { normalizedSourceFileForDerivedV1, type DerivedProject } from "./project-derive.js";

/** Offset `start` of `file` as a diagnostic's candidate position: message suffix and repair params. */
function candidatePositionV1(
  file: DerivedProject["files"][number],
  start: number,
): {
  readonly suffix: string;
  readonly params: Readonly<{
    candidateFile: string;
    candidateStart: number;
    candidateLine: number;
    candidateColumn: number;
  }>;
} {
  // The offset addresses the file's normalized source; a file without that provenance throws.
  normalizedSourceFileForDerivedV1(file);
  const before = file.module.source.slice(0, start);
  const line = before.split("\n").length;
  const column = start - before.lastIndexOf("\n");
  return {
    suffix: ` (candidate ${file.path}:${line}:${column})`,
    params: {
      candidateFile: file.path,
      candidateStart: start,
      candidateLine: line,
      candidateColumn: column,
    },
  };
}

/** Locate a nested effects refusal at its exact authored declaration owner. */
export function positionProjectEffectsRejectionV1(
  project: Pick<DerivedProject, "files">,
  error: unknown,
  modulePath?: string,
): unknown {
  if (
    !(error instanceof EffectsRejectError) ||
    error.fault !== "user" ||
    error.repair === undefined
  ) {
    return error;
  }
  const path = modulePath ?? error.meta?.modulePath;
  const localName = error.meta?.localName;
  const file = project.files.find((candidate) => candidate.path === path);
  const span =
    typeof localName === "string"
      ? (file?.module.fnSpans.get(localName) ?? file?.module.componentSpans.get(localName))
      : undefined;
  if (file === undefined || span === undefined) return error;
  // The existing source-derived declaration span is enough to locate a
  // nested refusal. Never guess an occurrence from a shared content id.
  const position = candidatePositionV1(file, span.start);
  return new EffectsRejectError(
    error.code,
    `${error.message.slice(error.code.length + 2)}${position.suffix}`,
    {
      ...error.meta,
      diagnostic: {
        fault: error.fault,
        repair: { ...error.repair, params: { ...error.repair.params, ...position.params } },
      },
    },
  );
}
