import {
  locateProjectRoot,
  type ReprintBatchResultV1,
  type ReprintResultV1,
} from "@karst/project-service";
import { ownReprintPathsV1 } from "@karst/authoring-surface/reprint-contract";
import { reprintControl } from "./control-client.js";
import {
  nodeProjectCommandDependencies,
  reportProjectError,
  type ProjectCommandDependencies,
} from "./command-common.js";

const REPRINT_USAGE = "usage: karst reprint [<module-path>...]";

export type ParsedReprintArgs =
  | { readonly kind: "paths"; readonly paths: readonly [string, ...string[]] | undefined }
  | { readonly kind: "usage" }
  /** The paths are malformed; `reason` says which and why. */
  | { readonly kind: "invalid"; readonly reason: string };

/**
 * Project-relative module paths, or undefined for every module file. Any
 * number of paths may be named; the service submits them in accepted chunks.
 */
export function parseReprintArgs(args: readonly string[]): ParsedReprintArgs {
  if (args.length === 0) return Object.freeze({ kind: "paths", paths: undefined });
  if (args.some((arg) => arg.startsWith("-"))) return Object.freeze({ kind: "usage" });
  try {
    return Object.freeze({
      kind: "paths",
      paths: ownReprintPathsV1([...args], Number.POSITIVE_INFINITY),
    });
  } catch (error) {
    return Object.freeze({
      kind: "invalid",
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

function renderChunk(result: ReprintResultV1): string[] {
  const lines: string[] = [];
  if (
    result.kind === "accepted" ||
    result.kind === "unchanged" ||
    result.kind === "confirmation-required"
  ) {
    lines.push(
      `accepted-head: seq=${result.snapshot.head.seq} project=${result.snapshot.head.projectId}`,
    );
  }
  if (result.kind === "accepted") {
    for (const path of result.reprinted) lines.push(`reprinted: ${path}`);
    lines.push(
      `source-synchronization: ${result.sourceSynchronization.kind === "not-applicable" ? "no source folder" : result.sourceSynchronization.kind}`,
      `application: ${result.application.kind}`,
      `served-promotion: ${result.servedPromotion.kind}`,
    );
  }
  if (result.kind === "confirmation-required") {
    lines.push(
      `confirmation-reasons: ${result.reasons.join(",")}`,
      "reprint carries no consent and accepted nothing",
    );
  }
  const diagnostics = "diagnostics" in result ? result.diagnostics : [];
  for (const diagnostic of diagnostics) {
    const repair =
      diagnostic.repair === undefined
        ? ""
        : ` [repair=${diagnostic.repair.id} params=${JSON.stringify(diagnostic.repair.params)}]`;
    lines.push(`diagnostic: ${diagnostic.code} ${diagnostic.message}${repair}`);
  }
  return lines;
}

/** The batch outcome: the stopping chunk's kind, else accepted when any chunk accepted, else unchanged. */
function reprintBatchKind(result: ReprintBatchResultV1): ReprintResultV1["kind"] {
  const stopped = result.chunks.find(
    (chunk) => chunk.kind !== "accepted" && chunk.kind !== "unchanged",
  );
  if (stopped !== undefined) return stopped.kind;
  return result.chunks.some((chunk) => chunk.kind === "accepted") ? "accepted" : "unchanged";
}

function renderReprint(result: ReprintBatchResultV1): readonly string[] {
  const lines = [`reprint: ${reprintBatchKind(result)}`];
  if (result.chunks.length === 1) {
    lines.push(...renderChunk(result.chunks[0]!));
  } else {
    result.chunks.forEach((chunk, index) => {
      lines.push(`chunk ${index + 1}: ${chunk.kind}`, ...renderChunk(chunk));
    });
  }
  for (const path of result.remaining) lines.push(`not-submitted: ${path}`);
  if (result.remaining.length > 0)
    lines.push("run karst reprint again to reprint the remaining files");
  return Object.freeze(lines);
}

export async function runReprintCli(
  args: readonly string[],
  dependencies: ProjectCommandDependencies = nodeProjectCommandDependencies(),
): Promise<number> {
  const parsed = parseReprintArgs(args);
  if (parsed.kind !== "paths") {
    if (parsed.kind === "invalid") dependencies.io.error(`reprint: ${parsed.reason}`);
    dependencies.io.error(REPRINT_USAGE);
    return 2;
  }
  try {
    const project = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    const result = await reprintControl(project, dependencies.controlChannel, parsed.paths);
    for (const line of renderReprint(result)) dependencies.io.out(line);
    const kind = reprintBatchKind(result);
    return kind === "accepted" || kind === "unchanged" ? 0 : 1;
  } catch (error) {
    return reportProjectError(error, dependencies, "connection");
  }
}
