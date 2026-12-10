import { locateProjectRoot } from "@karst/project-service/project-root";
import {
  parseProjectHistoryRequestV1,
  type HistoryShapeMisfitV1,
  type HistoryShapeRenameAnswerV1,
  type HistoryShapeRenameQuestionV1,
  type ProjectHistoryRequestV1,
  type ProjectHistoryResultV1,
} from "@karst/authoring-surface/project-history-contract";
import type { BrowserRestoreConfirmationV1 } from "@karst/authoring-surface/project-history-browser";
import { historyControl } from "./control-client.js";
import {
  nodeProjectCommandDependencies,
  reportProjectError,
  type ProjectCommandDependencies,
} from "./command-common.js";

const HISTORY_USAGE = [
  "usage: karst history revisions|milestones [--limit <1..100>] [--cursor <cursor>]",
  "       karst history revision <revision>",
  "       karst history source <revision> --path <path> [--offset <byte>] [--limit <bytes>]",
  "       karst history milestone --id <id> | status",
  "       karst history milestone-members --id <id> [--limit <1..100>] [--cursor <json>]",
  "       karst history create --title <title> [--description <text>] [--operation-id <id>]",
  "       karst history edit|complete|reopen|delete --id <id> --version <n> [fields] [--operation-id <id>]",
  "       karst history default --id <id|none> [--operation-id <id>]",
  "       karst history annotate <revision> --version <n> [--title <title|none>] [--description <text|none>] [--milestone <id|none>] [--operation-id <id>]",
  "       karst view revision <revision> | milestone --id <id> | latest [--operation-id <id>]",
  "       karst restore revision <revision> | milestone --id <id> | view [--title <title>] [--description <text>] [--milestone <id|none>] [--operation-id <id>]",
  "       <revision> is --revision <id> --record <id>, or --at <ref>: '#N' (the revision's number) or 4 or more",
  "       hex characters of its revision id, e.g. --at '#3' or --at a49aeaf. Quote '#N': the shell drops an unquoted #.",
  "       On confirmation-required, repeat the same restore options and operation ID with --confirm-assessment <id> --confirm-reasons '<JSON-array>'",
  '       and, when it lists misfits, --confirm-choices \'{"<misfit-id>":{"action":"<option>",...}}\' with one listed option per misfit.',
  '       When it lists rename questions, answer them first with --confirm-renames \'{"<question-id>":{"action":"rename","to":"<name>"}|{"action":"unrelated"}}\';',
  "       a later confirmation listing misfits repeats the renames to send again with the choices.",
  "       Add --json at the end for structured JSON lines.",
].join("\n");

/** The choice JSON that picks an option; a typed `set-value` names its value kind, a set its values. */
function optionChoice(option: Readonly<Record<string, unknown>>): string {
  if (option.action === "set-value" && option.input === "values")
    return `{"action":"set-value","value":<a non-empty array of ${(option.values as readonly string[]).map((value) => JSON.stringify(value)).join(", ")}>}`;
  if (option.action === "set-value" && "input" in option)
    return `{"action":"set-value","value":<${String(option.input)}>}`;
  if (option.action === "keep-one") return `{"action":"keep-one"}`;
  const { rows: _rows, ...choice } = option;
  return JSON.stringify(choice);
}

/**
 * Each misfit for a person: the rows, the choice JSON of every option, and what
 * blocks a delete or makes a value duplicate. A restore and an agent patch's confirmation list them alike.
 */
export function misfitLines(misfits: readonly HistoryShapeMisfitV1[]): readonly string[] {
  return misfits.flatMap((misfit) => [
    misfit.kind === "removed-data"
      ? `misfit ${misfit.id}: removed ${misfit.field === "" ? `entity ${misfit.entity}` : `field ${misfit.entity}.${misfit.field}`}` +
        ` holds ${misfit.rows} row(s); removed data is set to be deleted`
      : `misfit ${misfit.id}: ${misfit.rows} row(s) of ${misfit.entity}.${misfit.field} do not fit` +
        (misfit.value === undefined ? "" : ` (value ${JSON.stringify(misfit.value)})`),
    ...misfit.options.map((option) => `  option ${optionChoice(option)}: ${option.rows} row(s)`),
    ...(misfit.blockedBy ?? []).map(
      (block) =>
        `  delete not offered: ${block.rows} row(s) of ${block.entity}.${block.field} reference these rows`,
    ),
    ...(misfit.duplicating ?? []).map(
      (option) => `  not offered, would duplicate a unique value: ${optionChoice(option)}`,
    ),
    ...(misfit.emptying === undefined
      ? []
      : [
          `  remove-value not offered: ${misfit.emptying} row(s) hold no value that stays in required field ${misfit.field}`,
        ]),
    ...(misfit.options.length === 0
      ? ["  no option applies; cancel and change the data or the target"]
      : []),
  ]);
}

/**
 * Each rename question: what is removed and added, and the answer JSON of every option.
 * A restore and an agent patch's confirmation list them alike.
 */
export function renameQuestionLines(
  questions: readonly HistoryShapeRenameQuestionV1[],
): readonly string[] {
  return questions.flatMap((question) => [
    `rename question ${question.id}: ${question.kind === "field" ? `field ${question.entity}.${question.from}` : `collection ${question.from}`} is removed; is it renamed?`,
    ...question.options.map((option) => `  option ${JSON.stringify(option)}`),
  ]);
}

/** The renames JSON a retry sends: the answers already taken, then one `<option>` placeholder per question. */
export function renameAnswersTemplate(
  questions: readonly HistoryShapeRenameQuestionV1[],
  taken: Readonly<Record<string, HistoryShapeRenameAnswerV1>> | undefined,
): string {
  return `'{${[
    ...Object.entries(taken ?? {}).map(
      ([id, answer]) => `${JSON.stringify(id)}:${JSON.stringify(answer)}`,
    ),
    ...questions.map((question) => `${JSON.stringify(question.id)}:<option>`),
  ].join(",")}}'`;
}

/** The choices JSON a retry fills in: one `<option>` placeholder per misfit. */
export function misfitChoicesTemplate(misfits: readonly HistoryShapeMisfitV1[]): string {
  return `'{${misfits.map((misfit) => `${JSON.stringify(misfit.id)}:<option>`).join(",")}}'`;
}

/**
 * A restore confirmation for a person: the policy reasons, each misfit with the choice JSON of
 * every option and what blocks a delete, and the retry with `--confirm-choices`.
 */
function restoreConfirmationLines(input: {
  readonly operationId: string;
  readonly retry: string;
  readonly confirmation: BrowserRestoreConfirmationV1;
  readonly rejected?: boolean;
}): readonly string[] {
  const { confirmation } = input;
  const misfits = confirmation.misfits ?? [];
  const questions = confirmation.renameQuestions ?? [];
  return [
    input.rejected === true
      ? "restore confirmation changed; no revision accepted"
      : "restore confirmation required; no revision accepted",
    ...confirmation.reasons.map((reason) => `reason: ${reason}`),
    ...renameQuestionLines(questions),
    ...misfitLines(misfits),
    `retry: ${input.retry} --operation-id ${input.operationId} --confirm-assessment ${confirmation.assessmentId} ` +
      `--confirm-reasons '${JSON.stringify(confirmation.reasons)}'` +
      (questions.length > 0
        ? ` --confirm-renames ${renameAnswersTemplate(questions, confirmation.renames)}`
        : (confirmation.renames === undefined
            ? ""
            : ` --confirm-renames '${JSON.stringify(confirmation.renames)}'`) +
          (misfits.length === 0 ? "" : ` --confirm-choices ${misfitChoicesTemplate(misfits)}`)),
  ];
}

function restoreRetry(
  request: Extract<ProjectHistoryRequestV1, { kind: "restore_revision" }>,
): string {
  const target =
    request.target.kind === "revision"
      ? `revision ${
          "ref" in request.target.selector
            ? `--at '${request.target.selector.ref}'`
            : `--revision ${request.target.selector.acceptedRevisionId} --record ${request.target.selector.acceptedRecordId}`
        }`
      : request.target.kind === "milestone"
        ? `milestone --id ${request.target.milestoneId}`
        : "view";
  const metadata =
    request.metadata === undefined
      ? []
      : [
          ...(request.metadata.title === undefined
            ? []
            : [`--title ${JSON.stringify(request.metadata.title ?? "none")}`]),
          ...(request.metadata.description === undefined
            ? []
            : [`--description ${JSON.stringify(request.metadata.description ?? "none")}`]),
          ...(request.metadata.milestoneId === undefined
            ? []
            : [`--milestone ${request.metadata.milestoneId ?? "none"}`]),
        ];
  return ["karst restore", target, ...metadata].join(" ");
}

/** The human line names the settled outcome; JSON mode keeps the complete reply. */
export function formatHistoryCliResult(
  request: ProjectHistoryRequestV1,
  result: ProjectHistoryResultV1,
  json: boolean,
): readonly string[] {
  const operationId = request.kind === "read_history" ? undefined : request.operationId;
  if (json)
    return [JSON.stringify({ ...(operationId === undefined ? {} : { operationId }), ...result })];
  if (result.outcome === "refused")
    return result.diagnostics.map(
      (diagnostic) =>
        `${request.kind} refused: ${diagnostic.code}: ${diagnostic.message} repair=${diagnostic.repair.id} params=${JSON.stringify(diagnostic.repair.params)}`,
    );
  const value = result.value;
  if (
    request.kind === "restore_revision" &&
    value !== null &&
    typeof value === "object" &&
    "outcome" in value
  ) {
    const restored = value as {
      readonly outcome: unknown;
      readonly target?: unknown;
      readonly accepted?: { readonly acceptedRecordId?: string };
      readonly revisionAnnotation?: { readonly title?: string };
      readonly rejectedConfirmation?: boolean;
      readonly confirmation?: BrowserRestoreConfirmationV1;
      readonly warnings?: readonly {
        readonly code: string;
        readonly message: string;
        readonly repair: { readonly id: string; readonly params: unknown };
      }[];
    };
    if (restored.outcome === "confirmation-required" && restored.confirmation !== undefined) {
      return [
        ...restoreConfirmationLines({
          operationId: request.operationId,
          retry: restoreRetry(request),
          confirmation: restored.confirmation,
          ...(restored.rejectedConfirmation === true ? { rejected: true } : {}),
        }),
        `target: ${JSON.stringify(restored.target)}`,
      ];
    }
    const summary =
      restored.outcome === "accepted"
        ? "accepted a new revision"
        : restored.outcome === "unchanged"
          ? "unchanged; latest already matches the target"
          : String(restored.outcome);
    return [
      `restore ${summary}${restored.accepted?.acceptedRecordId === undefined ? "" : ` (${restored.accepted.acceptedRecordId})`}`,
      ...(restored.revisionAnnotation?.title === undefined
        ? []
        : [`title at acceptance: ${restored.revisionAnnotation.title}`]),
      ...(restored.warnings ?? []).map(
        (warning) =>
          `warning ${warning.code}: ${warning.message} repair=${warning.repair.id} params=${JSON.stringify(warning.repair.params)}`,
      ),
      JSON.stringify(value, null, 2) ?? "null",
    ];
  }
  if (
    request.kind === "update_history" &&
    value !== null &&
    typeof value === "object" &&
    "observationVersion" in value
  ) {
    const settled = value as { readonly changed?: boolean; readonly observationVersion: number };
    return [
      `history ${request.operation.kind}: ${settled.changed ? "changed" : "unchanged"} (observation ${settled.observationVersion})`,
      JSON.stringify(value, null, 2) ?? "null",
    ];
  }
  return [`${request.kind}: ${JSON.stringify(value, null, 2) ?? "null"}`];
}

function flags(args: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  if (args.length % 2 !== 0) throw new TypeError("every option needs a value");
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!;
    if (!key.startsWith("--") || key.length < 3 || Object.hasOwn(result, key))
      throw new TypeError(`invalid option ${key}`);
    result[key] = args[i + 1]!;
  }
  return result;
}

function only(row: Record<string, string>, names: readonly string[]): void {
  for (const name of Object.keys(row))
    if (!names.includes(name)) throw new TypeError(`unknown option ${name}`);
}
function required(row: Record<string, string>, key: string): string {
  const value = row[key];
  if (value === undefined) throw new TypeError(`missing ${key}`);
  return value;
}
function integer(row: Record<string, string>, key: string): number {
  const value = required(row, key);
  if (!/^(0|[1-9][0-9]*)$/u.test(value))
    throw new TypeError(`${key} must be a nonnegative integer`);
  return Number(value);
}
/** `--revision` and `--record`, or `--at <ref>` (`#N` or a hex prefix), never both. */
function selector(
  row: Record<string, string>,
): { acceptedRevisionId: string; acceptedRecordId: string } | { ref: string } {
  if (row["--at"] === undefined)
    return {
      acceptedRevisionId: required(row, "--revision"),
      acceptedRecordId: required(row, "--record"),
    };
  if (row["--revision"] !== undefined || row["--record"] !== undefined)
    throw new TypeError("--at excludes --revision and --record");
  return { ref: row["--at"] };
}
function nullable(value: string | undefined): string | null | undefined {
  return value === "none" ? null : value;
}
function metadata(row: Record<string, string>): Record<string, unknown> {
  return {
    ...(row["--title"] === undefined ? {} : { title: nullable(row["--title"]) }),
    ...(row["--description"] === undefined ? {} : { description: nullable(row["--description"]) }),
    ...(row["--milestone"] === undefined ? {} : { milestoneId: nullable(row["--milestone"]) }),
  };
}
function operationId(row: Record<string, string>): string {
  return row["--operation-id"] ?? `history:${globalThis.crypto.randomUUID()}`;
}
function target(command: string, row: Record<string, string>): Record<string, unknown> {
  if (command === "revision" || command === "accepted")
    return { kind: "revision", selector: selector(row) };
  for (const name of ["--revision", "--record", "--at"])
    if (row[name] !== undefined) throw new TypeError(`${name} applies only to a revision target`);
  if (command === "milestone") return { kind: "milestone", milestoneId: required(row, "--id") };
  if (command === "latest" || command === "view") return { kind: command };
  throw new TypeError(`unknown target ${command}`);
}

export function parseHistoryCliRequest(
  kind: "history" | "view" | "restore",
  args: readonly string[],
): ProjectHistoryRequestV1 {
  const [command, ...rest] = args;
  if (command === undefined) throw new TypeError("missing history command");
  const row = flags(rest);
  if (kind === "view") {
    only(
      row,
      command === "revision"
        ? ["--revision", "--record", "--at", "--operation-id"]
        : command === "milestone"
          ? ["--id", "--operation-id"]
          : ["--operation-id"],
    );
    return parseProjectHistoryRequestV1({
      kind: "view_revision",
      operationId: operationId(row),
      target: target(command, row),
    });
  }
  if (kind === "restore") {
    only(row, [
      "--revision",
      "--record",
      "--at",
      "--id",
      "--title",
      "--description",
      "--milestone",
      "--operation-id",
      "--confirm-assessment",
      "--confirm-reasons",
      "--confirm-choices",
      "--confirm-renames",
    ]);
    const supplied = metadata(row);
    const confirming =
      row["--confirm-assessment"] !== undefined ||
      row["--confirm-reasons"] !== undefined ||
      row["--confirm-choices"] !== undefined ||
      row["--confirm-renames"] !== undefined;
    if (
      confirming &&
      (row["--confirm-assessment"] === undefined ||
        row["--confirm-reasons"] === undefined ||
        row["--operation-id"] === undefined)
    ) {
      throw new TypeError(
        "restore confirmation requires --operation-id, --confirm-assessment and --confirm-reasons together",
      );
    }
    return parseProjectHistoryRequestV1({
      kind: "restore_revision",
      operationId: operationId(row),
      target: target(command, row),
      ...(Object.keys(supplied).length === 0 ? {} : { metadata: supplied }),
      ...(confirming
        ? {
            confirmation: {
              assessmentId: row["--confirm-assessment"],
              reasons: JSON.parse(row["--confirm-reasons"]!),
              ...(row["--confirm-choices"] === undefined
                ? {}
                : { choices: JSON.parse(row["--confirm-choices"]) }),
              ...(row["--confirm-renames"] === undefined
                ? {}
                : { renames: JSON.parse(row["--confirm-renames"]) }),
            },
          }
        : {}),
    });
  }
  if (command === "status") {
    only(row, []);
    return parseProjectHistoryRequestV1({ kind: "read_history", query: { kind: "status" } });
  }
  if (command === "revisions" || command === "milestones") {
    only(row, ["--limit", "--cursor"]);
    let cursor: unknown = row["--cursor"];
    if (command === "revisions" && cursor !== undefined) cursor = JSON.parse(cursor as string);
    return parseProjectHistoryRequestV1({
      kind: "read_history",
      query: {
        kind: command,
        ...(row["--limit"] === undefined ? {} : { limit: integer(row, "--limit") }),
        ...(cursor === undefined ? {} : { cursor }),
      },
    });
  }
  if (command === "milestone-members") {
    only(row, ["--id", "--limit", "--cursor"]);
    return parseProjectHistoryRequestV1({
      kind: "read_history",
      query: {
        kind: command,
        milestoneId: required(row, "--id"),
        ...(row["--limit"] === undefined ? {} : { limit: integer(row, "--limit") }),
        ...(row["--cursor"] === undefined ? {} : { cursor: JSON.parse(row["--cursor"]) }),
      },
    });
  }
  if (command === "revision" || command === "milestone") {
    only(row, command === "revision" ? ["--revision", "--record", "--at"] : ["--id"]);
    return parseProjectHistoryRequestV1({
      kind: "read_history",
      query:
        command === "revision"
          ? { kind: "revision", selector: selector(row) }
          : { kind: "milestone", milestoneId: required(row, "--id") },
    });
  }
  if (command === "source") {
    only(row, ["--revision", "--record", "--at", "--path", "--offset", "--limit"]);
    return parseProjectHistoryRequestV1({
      kind: "read_history",
      query: {
        kind: "source",
        selector: selector(row),
        path: required(row, "--path"),
        ...(row["--offset"] === undefined ? {} : { offset: integer(row, "--offset") }),
        ...(row["--limit"] === undefined ? {} : { limit: integer(row, "--limit") }),
      },
    });
  }
  let operation: Record<string, unknown>;
  switch (command) {
    case "create":
      only(row, ["--title", "--description", "--operation-id"]);
      operation = {
        kind: "create-milestone",
        title: required(row, "--title"),
        ...(row["--description"] === undefined
          ? {}
          : { description: nullable(row["--description"]) }),
      };
      break;
    case "edit":
      only(row, ["--id", "--version", "--title", "--description", "--operation-id"]);
      operation = {
        kind: "edit-milestone",
        milestoneId: required(row, "--id"),
        expectedVersion: integer(row, "--version"),
        ...(row["--title"] === undefined ? {} : { title: row["--title"] }),
        ...(row["--description"] === undefined
          ? {}
          : { description: nullable(row["--description"]) }),
      };
      break;
    case "complete":
      only(row, ["--id", "--version", "--revision", "--record", "--operation-id"]);
      operation = {
        kind: "complete-milestone",
        milestoneId: required(row, "--id"),
        expectedVersion: integer(row, "--version"),
        ...(row["--revision"] === undefined && row["--record"] === undefined
          ? {}
          : { target: selector(row) }),
      };
      break;
    case "reopen":
    case "delete":
      only(row, ["--id", "--version", "--operation-id"]);
      operation = {
        kind: `${command}-milestone`,
        milestoneId: required(row, "--id"),
        expectedVersion: integer(row, "--version"),
      };
      break;
    case "default":
      only(row, ["--id", "--operation-id"]);
      operation = { kind: "set-default-milestone", milestoneId: nullable(required(row, "--id")) };
      break;
    case "annotate":
      only(row, [
        "--revision",
        "--record",
        "--at",
        "--version",
        "--title",
        "--description",
        "--milestone",
        "--operation-id",
      ]);
      operation = {
        kind: "annotate-revision",
        selector: selector(row),
        expectedVersion: integer(row, "--version"),
        metadata: metadata(row),
      };
      break;
    default:
      throw new TypeError(`unknown history command ${command}`);
  }
  return parseProjectHistoryRequestV1({
    kind: "update_history",
    operationId: operationId(row),
    operation,
  });
}

export async function runHistoryCli(
  kind: "history" | "view" | "restore",
  args: readonly string[],
  dependencies: ProjectCommandDependencies = nodeProjectCommandDependencies(),
): Promise<number> {
  let request: ProjectHistoryRequestV1;
  const json = args.at(-1) === "--json";
  const parsedArgs = json ? args.slice(0, -1) : args;
  try {
    request = parseHistoryCliRequest(kind, parsedArgs);
  } catch (error) {
    dependencies.io.error(
      `${error instanceof Error ? error.message : String(error)}\n${HISTORY_USAGE}`,
    );
    return 2;
  }
  try {
    const project = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    if (request.kind !== "read_history")
      dependencies.io.out(
        json
          ? JSON.stringify({ phase: "sent", operationId: request.operationId })
          : `operation-id: ${request.operationId}`,
      );
    const result = await historyControl(project, dependencies.controlChannel, request);
    if (result.outcome === "refused") {
      for (const line of formatHistoryCliResult(request, result, json))
        (json ? dependencies.io.out : dependencies.io.error)(line);
      return 1;
    }
    for (const line of formatHistoryCliResult(request, result, json)) dependencies.io.out(line);
    return 0;
  } catch (error) {
    return reportProjectError(error, dependencies, "connection");
  }
}
