import { hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";

import type { ResolutionQueryV1 } from "./project-resolution-index.js";

export interface PreparedProjectAdmissionImpactGapFactV1 {
  readonly id: `b3:${string}`;
  readonly ownerPath: string;
  readonly axis: "imports";
  readonly phase: "resolution";
  readonly reason: string;
  readonly mayTargetPaths: readonly string[];
}

export type ProjectAdmissionImpactGapObservationV1 = (
  operation: "path-index-read" | "resolution-row-read" | "gap-row",
  path: string,
) => void;

function canonicalGap(
  input: Omit<PreparedProjectAdmissionImpactGapFactV1, "id">,
): PreparedProjectAdmissionImpactGapFactV1 {
  const owned = Object.freeze({
    ...input,
    mayTargetPaths: Object.freeze(
      [...new Set(input.mayTargetPaths)].sort(canonicalBytewiseCompare),
    ),
  });
  return Object.freeze({
    id: hashCanonicalId(
      "b3:",
      new TextEncoder().encode(
        JSON.stringify([
          "prepared-project-admission-impact-gap/1",
          owned.ownerPath,
          owned.axis,
          owned.phase,
          owned.reason,
          owned.mayTargetPaths,
        ]),
      ),
    ),
    ...owned,
  });
}

function rowsAtPath(
  rows: readonly ResolutionQueryV1[],
  path: string,
  observe: ProjectAdmissionImpactGapObservationV1,
): readonly ResolutionQueryV1[] {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    observe("path-index-read", rows[middle]!.sourcePath);
    if (canonicalBytewiseCompare(rows[middle]!.sourcePath, path) < 0) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (rows[end]?.sourcePath === path) end += 1;
  return rows.slice(low, end);
}

/**
 * Exact unresolved authored-project import frontiers for addressed owners.
 * Installed and reserved imports are separate authorities and never fabricate
 * an authored-project `mayTarget` domain here.
 */
export function projectAdmissionImpactGapFactsV1(
  resolutions: readonly ResolutionQueryV1[],
  paths: readonly string[],
  observe: ProjectAdmissionImpactGapObservationV1 = () => {},
): readonly PreparedProjectAdmissionImpactGapFactV1[] {
  const gaps = new Map<string, PreparedProjectAdmissionImpactGapFactV1>();
  for (const path of [...new Set(paths)].sort(canonicalBytewiseCompare)) {
    for (const row of rowsAtPath(resolutions, path, observe)) {
      observe("resolution-row-read", path);
      if (
        row.status === "resolved" ||
        (row.domain !== "project-module" && row.domain !== "stylesheet")
      )
        continue;
      const gap = canonicalGap({
        ownerPath: path,
        axis: "imports",
        phase: "resolution",
        reason: `${row.domain}:${row.status}:${row.specifier}:${row.imported ?? "*"}`,
        mayTargetPaths: row.candidateDomain,
      });
      observe("gap-row", path);
      gaps.set(gap.id, gap);
    }
  }
  return Object.freeze(
    [...gaps.values()].sort((left, right) => canonicalBytewiseCompare(left.id, right.id)),
  );
}
