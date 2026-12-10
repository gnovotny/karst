import { locateProjectRoot } from "@karst/project-service/project-root";
import { confirmProjectControl } from "./control-client.js";
import type { DependencyChangeResultV2 } from "@karst/authoring-surface/dependency-change-contract";
import {
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
  type HistoryShapeMisfitChoiceV1,
  type HistoryShapeRenameAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import type { ProjectControlStatus } from "@karst/project-service";
import {
  misfitChoicesTemplate,
  misfitLines,
  renameAnswersTemplate,
  renameQuestionLines,
} from "./history-command.js";
import { renderDatabaseCleanup } from "./database-cleanup-command.js";
import {
  nodeProjectCommandDependencies,
  renderProjectStatus,
  reportProjectError,
  type ProjectCommandDependencies,
} from "./command-common.js";

export const CONFIRM_USAGE = [
  'usage: karst confirm <operation-id> [--choices \'{"<misfit-id>":{"action":"<option>",...}}\'] [--renames \'{"<question-id>":<answer>}\']',
  "       --choices answers each misfit (database rows an agent's change does not fit) with one listed option.",
  '       --renames answers each rename question with {"action":"rename","to":"<name>"} or {"action":"unrelated"};',
  "       rename questions are answered first, and the renames listed beside misfits are sent again with --choices.",
].join("\n");

type ConfirmArgs = {
  readonly operationId: string;
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
};
function parseConfirmArgs(args: readonly string[]): ConfirmArgs | undefined {
  const operationId = args[0];
  if (
    operationId === undefined ||
    operationId.length === 0 ||
    operationId.includes("\0") ||
    operationId.startsWith("--")
  )
    return undefined;
  if (args.length % 2 !== 1) return undefined;
  const options = new Map<string, string>();
  for (let at = 1; at < args.length; at += 2) {
    const key = args[at]!;
    if ((key !== "--choices" && key !== "--renames") || options.has(key)) return undefined;
    options.set(key, args[at + 1]!);
  }
  try {
    const choices = options.get("--choices");
    const renames = options.get("--renames");
    return {
      operationId,
      ...(choices === undefined
        ? {}
        : { choices: parseHistoryShapeMisfitChoicesV1(JSON.parse(choices)) }),
      ...(renames === undefined
        ? {}
        : { renames: parseHistoryShapeRenameAnswersV1(JSON.parse(renames)) }),
    };
  } catch {
    return undefined;
  }
}

/**
 * A working-draft operation still asking after the confirm: its rename questions or
 * misfits with their options, and the retry with `--renames` or `--choices`.
 */
function pendingMisfitLines(status: ProjectControlStatus, operationId: string): readonly string[] {
  const confirmation = status.confirmation;
  const operation =
    confirmation.kind === "agent-working-draft"
      ? confirmation.operations.find((row) => row.operationId === operationId)
      : undefined;
  if (operation === undefined) return [];
  const { reasons, misfits, renameQuestions, renames } = operation.classification;
  if (renameQuestions !== undefined) {
    return [
      ...reasons.map((reason) => `reason: ${reason}`),
      ...renameQuestionLines(renameQuestions),
      `retry: karst confirm ${operationId} --renames ${renameAnswersTemplate(renameQuestions, renames)}`,
    ];
  }
  if (misfits === undefined) return [];
  return [
    ...reasons.map((reason) => `reason: ${reason}`),
    ...misfitLines(misfits),
    `retry: karst confirm ${operationId} --choices ${misfitChoicesTemplate(misfits)}` +
      (renames === undefined ? "" : ` --renames '${JSON.stringify(renames)}'`),
  ];
}
function renderDependencyChange(result: DependencyChangeResultV2): readonly string[] {
  const lines = [`dependency-change: ${result.outcome} changeId=${result.changeId}`];
  if (result.outcome === "accepted" && result.dependencyIdentity !== null) {
    lines.push(`dependencyIdentity=${result.dependencyIdentity}`);
  }
  // Each direct package the change moved: `changed: zod none -> 3.23.8`.
  for (const change of result.changed)
    lines.push(`changed: ${change.name} ${change.from ?? "none"} -> ${change.to ?? "none"}`);
  for (const entry of [...result.warnings, ...result.diagnostics])
    lines.push(`${entry.code} ${entry.message}`);
  return Object.freeze(lines);
}

export async function runConfirmCli(
  args: readonly string[],
  dependencies: ProjectCommandDependencies = nodeProjectCommandDependencies(),
): Promise<number> {
  const parsed = parseConfirmArgs(args);
  if (parsed === undefined) {
    dependencies.io.error(CONFIRM_USAGE);
    return 2;
  }
  const { operationId, choices, renames } = parsed;
  try {
    const project = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    const result = await confirmProjectControl(
      project,
      dependencies.controlChannel,
      operationId,
      choices,
      renames,
    );
    dependencies.io.out(`confirmation: ${result.outcome.kind}`);
    if ("diagnostics" in result.outcome && result.outcome.diagnostics !== undefined) {
      for (const diagnostic of result.outcome.diagnostics) {
        dependencies.io.out(
          `${diagnostic.code}: ${diagnostic.message}` +
            (diagnostic.repair === undefined
              ? ""
              : ` repair=${diagnostic.repair.id} params=${JSON.stringify(diagnostic.repair.params)}`),
        );
      }
    }
    if (result.outcome.kind === "confirmation-required") {
      for (const line of pendingMisfitLines(result.status, operationId)) dependencies.io.out(line);
    }
    if (result.outcome.kind === "database-cleanup") {
      for (const line of renderDatabaseCleanup(result.outcome.result)) dependencies.io.out(line);
      return result.outcome.result.outcome === "completed" ? 0 : 1;
    }
    if (result.outcome.kind === "dependency-change") {
      for (const line of renderDependencyChange(result.outcome.result)) dependencies.io.out(line);
      const outcome = result.outcome.result.outcome;
      return outcome === "accepted" || outcome === "unchanged" ? 0 : 1;
    }
    for (const line of renderProjectStatus(result.status)) dependencies.io.out(line);
    return 0;
  } catch (error) {
    return reportProjectError(error, dependencies, "connection");
  }
}
