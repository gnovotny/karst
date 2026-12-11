// The activity model: a conversation's messages grouped into turns, and each tool call read as one
// row whose sentence comes from its decoded result, never from model text
// (`docs/specs/helm.md#panel-and-composer`). Pure: no Solid, no DOM.
//
// Ported from EmDash Build (MIT, `src/client/components/`): the display state from
// `ToolCard.tsx:915-923`, running and stopped labels from `ToolCard.tsx:389-406`, the correction
// pass from `BuildDetails.tsx:222-275`, the final text rule from `BuildDetails.tsx:355-371` and the
// done test from `BuildDetails.tsx:194-197`. Proof and words are Karst's (rulings 3, 9, 10).

import {
  APP_INTENT_MAX_CHARS,
  APP_STALE_LIST_DETAIL,
  APP_STEP_UNSETTLED_FIRST_NAME_DETAIL,
  APP_STEP_UNSETTLED_NAME_DETAIL,
  ownAppStepResultsV1,
  type AppRequestEndingV1,
  type AppRequestRefusalV1,
  type AppStepKindV1,
  type AppStepResultV1,
} from "@karst/authoring-surface/app-tools-contract";
import {
  isDatabaseCleanupRowPlanV1,
  ownDatabaseCleanupResultV1,
} from "@karst/authoring-surface/database-cleanup-contract";
import {
  ownDependencyChangeResultV2,
  type DependencyChangeResultV2,
  type DependencyVersionChangeV2,
} from "@karst/authoring-surface/dependency-change-contract";
import { SOURCE_MUTATION_STOPPED_V1 } from "@karst/authoring-surface/source-mutation-stopped";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import { bashCardView } from "./bash-card";
import { classifierRecord, openClassifierQuestion } from "./classifier-record";
import { pendingMisfitConfirmation } from "./misfit-confirmation";
import { KARST_PROVIDER_ID, karstKeyExhausted, karstOutputCapRetry } from "./karst-provider";
import { providerErrorKind, providerErrorSentence, type ProviderErrorKind } from "./provider-error";
import {
  carriedPlanOf,
  continuationDetails,
  isPlanCall,
  lastPlanCallOf,
  planHeading,
  turnPlanOf,
  type TurnPlan,
} from "./plan";
import type {
  HelmClassifierRecordV1,
  HelmClassifierTurnV1,
  HelmClassifierWaitingV1,
  HelmQuestion,
  HelmTurnEndDetailsV2,
} from "./protocol";
import {
  PI_EXITED_MID_MESSAGE,
  type HelmAssistantMessage,
  type HelmCustomMessage,
  type HelmImagePart,
  type HelmMessage,
  type HelmNestedToolCall,
  type HelmPart,
  type HelmOtherMessage,
  type HelmSummaryMessage,
  type HelmTextPart,
  type HelmThinkingPart,
  type HelmToolCall,
  type HelmToolPart,
  type HelmToolResultMessage,
  type HelmUnknownPart,
  type HelmUserMessage,
} from "./state";
import { streamedArgs, type StreamedSection } from "./streamed-args";
import {
  codedDiagnostics,
  confirmationReasonsOf,
  detailsOf,
  diagnosticsOf,
  dryRunOf,
  loadedToolsOf,
  type DryRunView,
  mcpObjectOf,
  mcpResultOf,
  observationOf,
  questionReplyOf,
  record,
  refusedRequestOf,
  resultOf,
  string,
  targetResultOf,
} from "./tool-result";
import { isKarstKeyRetry, isPersonRetry, isTurnEnd, turnEndDetails } from "./turn-end";

// ---------------------------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------------------------

/**
 * How a row looks (`data-tool-state`). `running`: executing in a live turn. `complete`: a final
 * result that is not a failure. `failed`: a routine failure that folds with a failure colour
 * (ruling 12). `error`: a failure that stays open. `recovering`: a refusal, a save the page
 * failed on or a save not served, which a later save in this live turn could still resolve
 * ("Refused, still working"). `resolved`: one a later save resolved ("Refused, later saved").
 * `interrupted`: stopped before a final result.
 */
export type ToolRowState =
  | "running"
  | "complete"
  | "failed"
  | "error"
  | "recovering"
  | "resolved"
  | "interrupted";

/** One tool call as a row. */
export interface ToolRowView {
  /** The row's sentence (plan section 4 table); it counts the files it read or changed. */
  readonly label: string;
  /** The full paths the call named, comma-separated, for a chip or title; null when it named none. */
  readonly detail: string | null;
  /** `label` already counts `detail`'s paths, so a host shows no separate path chip. */
  readonly named: boolean;
  /** An `app_act` call that ended: each step it reported, one line each, in list order. */
  readonly steps?: readonly string[];
  /**
   * False when the row has its final result to show: one that did not decode, so `label` is only
   * the tool name and status (ruling 3), or one whose sentence does not say what it holds (a
   * program's answer). True otherwise, also before a final result arrives.
   */
  readonly decoded: boolean;
  readonly state: ToolRowState;
  /**
   * What the call asked for, as a host shows it after `label`: `get_guidance`'s topic and section,
   * `explain_diagnostic`'s code. Absent for other tools and before the arguments are complete.
   */
  readonly subject?: readonly string[];
  /** The last part of `label` a host draws as a chip: the route an app call ended on, cut. */
  readonly badge?: string;
  /** The whole route `badge` shows, which the chip links to. Page-written: a host checks it. */
  readonly route?: string;
  /**
   * An app call's intent, which starts `label`: a host that draws `badge` apart shows it alone,
   * without the word that joins it to the route.
   */
  readonly intent?: string;
  /**
   * The line a host shows under a save titled by its revision title: the call's
   * `metadata.description`, else what the save did in words ("Created recipe CRUD").
   */
  readonly description?: string;
  /**
   * The id of a dependency change this call left waiting for the person's confirmation, while no
   * ending for it is known (`TurnActivityInput.dependencyEndings`): a host offers its review.
   */
  readonly heldChange?: string;
}

/**
 * How a dependency change that waited for confirmation ended (`DependencyChangeStatusV2.ended`),
 * or `lost`: the service no longer knows it (it restarted since), so nothing waits on it.
 */
export type DependencyEnding = DependencyChangeResultV2 | "lost";

/** Held dependency changes' endings by change id. */
export type DependencyEndings = ReadonlyMap<string, DependencyEnding>;

const NO_ENDINGS: DependencyEndings = new Map();

/**
 * What a row's turn adds to its call. `live`: the turn runs, so a pending or running call is
 * running rather than interrupted (default true). `resolution`: from the turn's correction pass.
 */
export interface ToolRowContext {
  readonly live?: boolean;
  readonly resolution?: RowResolution | null;
}

/** `resolved`: a later save on the target proves or repairs the row; `recovering`: one could. */
export type RowResolution = "recovering" | "resolved";

type Tone = "complete" | "failed" | "error";

/**
 * The resolve rules: by the result's target, by its paths, and by the call's `target` argument
 * for a request refused before it reached a target; a draft without diagnostics that a later
 * save took; and, by a later served save on its target, a save not served (`held`) or that
 * failed on the page or the server (`page`, `server`).
 */
type Resolve = "target" | "paths" | "request" | "drafted" | "held" | "page" | "server";

/** What a final result says, decoded once per row. */
interface RowFacts {
  readonly sentence: string;
  readonly detail: string | null;
  readonly tone: Tone;
  /** Never folds before resolution (plan section 4, Open rows). */
  readonly hold: boolean;
  /** Its card asks the person to confirm misfits or renames (`MisfitConfirm`). */
  readonly confirm?: true;
  /** Its card asks the person as an open question does: a row hold awaiting their answer. */
  readonly asks?: true;
  /** A `bash` run's own words, before its edit's sentence. */
  readonly prefix?: string;
  /** The source-target result the row carries: its own, or a `bash` row's `edit`. */
  readonly edit?: EditFacts;
  /** `source_read` paths, for the summary's count. */
  readonly reads?: readonly string[];
  /**
   * The row shows its result: it did not decode (the sentence is the tool name and status), or its
   * sentence does not say what it holds.
   */
  readonly undecoded?: true;
  /** `app_act`'s step lines. */
  readonly steps?: readonly string[];
  /** The route in the sentence (`ToolRowView.badge`). */
  readonly badge?: string;
  /** That route whole (`ToolRowView.route`). */
  readonly route?: string;
  /** The intent the sentence starts with (`ToolRowView.intent`). */
  readonly intent?: string;
  /** The line under a titled save (`ToolRowView.description`). */
  readonly description?: string;
  /** A dependency change waiting for confirmation (`ToolRowView.heldChange`). */
  readonly heldChange?: string;
}

interface EditFacts {
  /** `project`, or `program:<id>`; null for a request refused before it reached a target. */
  readonly target: string | null;
  readonly status: SourceTargetResultV1["status"];
  /** The result's `paths`; empty when it has none. */
  readonly paths: readonly string[];
  readonly resolve: Resolve | null;
  /** The sentence counts (an attachment's names) the paths already. */
  readonly named: boolean;
  /** The save of a person's own file, told by its name. */
  readonly attachment?: true;
  /** An `application_write`'s operations in words ("created recipe CRUD"), when it has no paths. */
  readonly changes?: string;
  /** A save's revision title, as the call's `metadata.title` gave it (`revisionWords`). */
  readonly title?: string;
  /** A served save proves `held` rows; a repairing one proves failed ones too (`renderedOf`). */
  readonly proves?: "served" | "repaired";
  /** A saved project write's accepted revision (`savedBasis`). */
  readonly revision?: string;
}

const ellipsis = "…";

function basename(path: string): string {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || path;
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function names(paths: readonly string[]): string {
  return paths.map(basename).join(", ");
}

function detailOf(paths: readonly string[]): string | null {
  return paths.length === 0 ? null : paths.join(", ");
}

function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** `Refused: KST_UNRESOLVED_IDENTIFIER, KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS`, or `Refused` with no coded diagnostic. */
function refusedSentence(lead: string, result: unknown): string {
  const codes = unique(diagnosticsOf(result).map((item) => item.code));
  return codes.length === 0 ? lead : `${lead}: ${codes.join(", ")}`;
}

/** The call has its final result (`isToolDone`, `BuildDetails.tsx:194-197`). */
function hasFinalResult(part: HelmToolCall): boolean {
  return (
    part.status === "completed" || (part.status === "error" && part.interruption === undefined)
  );
}

/** Stopped before a final result: Pi interrupted it, or Pi's summary left it unfinished. */
function isStopped(part: HelmToolCall): boolean {
  return part.status === "unfinished" || part.interruption !== undefined;
}

function targetKey(result: SourceTargetResultV1): string {
  return result.target.kind === "project" ? "project" : `program:${result.target.programId}`;
}

/** Tools whose refusal resolves by its own paths (rule 2). */
const PATH_RESOLVED = new Set(["apply_patch", "source_edit", "bash"]);

/** Tools whose refusal resolves by its result's target (rule 1). */
const TARGET_RESOLVED = new Set(["accept_draft", "application_write"]);

/** The writers: a request of one, refused before it reached a target, resolves by its `target` argument. */
const WRITERS = new Set(["application_write", "apply_patch", "source_edit", "accept_draft"]);

/** What one `application_write` operation does, as verb and object; null without a short name. */
function operationWords(operation: Record<string, unknown>): string | null {
  const named = (verb: string, value: unknown, suffix = ""): string | null => {
    const name = string(value);
    return name === undefined || name === "" ? null : `${verb} ${clip(name, 48)}${suffix}`;
  };
  switch (operation.kind) {
    case "app.update":
      return "update app settings";
    case "assembly.create": {
      const collection = string(record(operation.params)?.collection);
      const blueprint = string(operation.blueprint);
      return named(
        "create",
        collection === undefined || blueprint === undefined
          ? blueprint
          : `${collection} ${blueprint}`,
      );
    }
    case "instance.create": {
      const template = record(operation.template);
      return named(
        "create",
        operation.name ?? template?.library ?? record(template?.project)?.export,
      );
    }
    case "collection.create":
      return named("create collection", operation.name);
    case "collection.field.add": {
      const fields = rowsIn(operation.fields);
      return fields.length === 1
        ? named("add field", fields[0]!.name)
        : fields.length === 0
          ? null
          : `add ${plural(fields.length, "field")}`;
    }
    case "area.create":
      return named("create area", operation.name ?? operation.slug);
    case "area.update":
      return named("update area", operation.area);
    case "area.dissolve":
      return named("dissolve area", operation.area);
    case "area.delete":
      return named("delete area", operation.area);
    case "component.extract":
      return named("extract", operation.name);
    case "parameter.add":
      return named("add parameter", operation.name);
    case "parameter.remove":
      return named("remove parameter", operation.name);
    case "recipe.expand":
      return named("apply recipe", operation.recipe);
    case "jsx.property.set":
    case "jsx.property.remove":
    case "jsx.content.set":
    case "jsx.remove":
    case "jsx.move":
      return "edit elements";
    default:
      return null;
  }
}

const CHANGE_APPLICATION = "change the application";
const CHANGED_APPLICATION = "changed the application";

/** The verbs of `operationWords` whose past form is not the verb and "ed" or "d". */
const PAST: Readonly<Record<string, string>> = { apply: "applied" };

/** "create recipe CRUD" as "creating recipe CRUD". */
function progressiveWords(words: string): string {
  return words.replace(/^\w+/u, (verb) =>
    verb.endsWith("e") && !verb.endsWith("ee") ? `${verb.slice(0, -1)}ing` : `${verb}ing`,
  );
}

/** "create recipe CRUD" as "created recipe CRUD". */
function pastWords(words: string): string {
  return words.replace(
    /^\w+/u,
    (verb) => PAST[verb] ?? `${verb}${verb.endsWith("e") ? "d" : "ed"}`,
  );
}

/**
 * An `application_write`'s operations in words: "create recipe CRUD", "update app settings". An
 * operation its entry reports `unchanged` is left out. More than two different ones, or one without
 * a short name, read "change the application".
 */
function writeChanges(args: unknown, result: unknown): readonly string[] {
  const unchanged = new Set(
    rowsIn(record(result)?.entries)
      .filter((entry) => entry.outcome === "unchanged")
      .map((entry) => entry.index),
  );
  const words = unique(
    rowsIn(record(args)?.operations)
      .filter((_, index) => !unchanged.has(index))
      .map((operation) => operationWords(operation) ?? CHANGE_APPLICATION),
  );
  return words.length === 0 || words.length > 2 || words.includes(CHANGE_APPLICATION)
    ? [CHANGE_APPLICATION]
    : words;
}

/** A writer's call's revision metadata, each part null when the call gave none. */
interface RevisionWords {
  readonly title: string | null;
  readonly description: string | null;
}

/**
 * The revision title and description a writer's call gave (`metadata`), as written. The title names
 * what the change is for, so a saved row reads as it, as History does; the description goes under
 * the row.
 */
function revisionWords(args: unknown): RevisionWords {
  const metadata = record(record(args)?.metadata);
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  return { title: text(metadata?.title), description: text(metadata?.description) };
}

/**
 * The line under a writer's row: the call's description, or else, under a title, `done`, the words
 * the row would read as without it; absent without either.
 */
function descriptionOf(revision: RevisionWords | undefined, done: string): string | undefined {
  return revision?.description ?? (revision?.title == null ? undefined : done);
}

/**
 * `changes`: an `application_write`'s operations (`writeChanges`), which a save or draft without
 * paths reads as. `revision`: the call's revision title, which a save reads as before either, and
 * the line under it (`descriptionOf`).
 * `attachment`: the save of a person's own file, which it names; code is counted.
 */
function targetFacts(
  toolName: string,
  result: SourceTargetResultV1,
  changes?: readonly string[],
  attachment?: true,
  revision?: RevisionWords,
): RowFacts {
  const paths = result.paths ?? [];
  const detail = detailOf(paths);
  const edit = (resolve: Resolve | null, named = false): EditFacts => ({
    target: targetKey(result),
    status: result.status,
    paths,
    resolve,
    named,
  });
  const subject =
    paths.length === 0
      ? "source"
      : attachment === true
        ? names(paths)
        : plural(paths.length, "file");
  switch (result.status) {
    case "saved": {
      const rendered = renderedOf(result);
      const open = rendered?.resolve !== undefined;
      const words = paths.length === 0 ? changes?.map(pastWords).join(", ") : undefined;
      const done = words === undefined ? `Saved ${subject}` : upperFirst(words);
      const did = revision?.title ?? done;
      const description = descriptionOf(revision, done);
      return {
        sentence: rendered?.words === undefined ? did : `${did}, ${rendered.words}`,
        ...(description === undefined ? {} : { description }),
        detail: rendered?.message ?? detail,
        tone: open ? "error" : "complete",
        hold: open,
        edit: {
          ...edit(rendered?.resolve ?? null, true),
          ...(words === undefined ? {} : { changes: words }),
          ...(revision?.title == null ? {} : { title: revision.title }),
          ...(attachment === undefined ? {} : { attachment }),
          ...(rendered?.proves === undefined ? {} : { proves: rendered.proves }),
          ...(result.savedBasis?.kind === "project"
            ? { revision: result.savedBasis.snapshot.accepted.acceptedRevisionId }
            : {}),
        },
      };
    }
    case "unchanged":
      return {
        sentence: "Nothing to save",
        detail,
        tone: "complete",
        hold: false,
        edit: edit(null),
      };
    case "discarded":
      return {
        sentence: "Discarded the draft",
        detail,
        tone: "complete",
        hold: false,
        edit: edit(null),
      };
    case "uncertain":
      return {
        sentence: "Outcome unknown when the call ended",
        detail,
        tone: "error",
        hold: true,
        edit: edit(null),
      };
    case "confirmation-required": {
      const reasons =
        result.confirmation === undefined ? [] : confirmationReasonsOf(result.confirmation);
      return {
        sentence:
          reasons.length === 0
            ? "Asked for confirmation"
            : `Asked for confirmation: ${reasons.join(", ")}`,
        detail,
        tone: "complete",
        hold: true,
        ...(pendingMisfitConfirmation(result) === null ? {} : { confirm: true as const }),
        edit: edit(null),
      };
    }
    case "drafted":
      if (result.diagnostics.length === 0)
        return {
          sentence:
            paths.length === 0 && changes !== undefined
              ? `Drafted: ${changes.join(", ")}, not saved`
              : `Drafted ${subject}, not saved`,
          detail,
          tone: "complete",
          hold: false,
          edit: edit("drafted", true),
        };
      return {
        sentence: refusedSentence("Refused", result),
        detail,
        tone: "error",
        hold: true,
        edit: edit("target"),
      };
    case "refused": {
      const resolve = TARGET_RESOLVED.has(toolName)
        ? "target"
        : PATH_RESOLVED.has(toolName) && paths.length > 0
          ? "paths"
          : null;
      return {
        sentence: refusedSentence("Refused", result),
        detail,
        tone: "error",
        hold: true,
        edit: edit(resolve),
      };
    }
  }
}

/** One line of at most `max` characters: page-written text goes into a sentence bounded. */
function clip(value: string, max: number): string {
  const line = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}${ellipsis}`;
}

/** The objects of an array; anything else is no rows. */
function rowsIn(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value)
    ? (value as readonly unknown[]).map(record).filter((row) => row !== null)
    : [];
}

const RENDERED_OUTCOMES = new Set(["shown", "partly-shown", "failed", "not-observed"]);

/**
 * A saved project result's `rendered` as its row tells it: the words after "Saved x, " (only for a
 * failure or a save not served: what pages showed is the agent's evidence, not the row's), the
 * row's resolve rule when it stays open, what it proves for earlier rows, and a hold's message.
 * Null without the field or with an `outcome` not of the four. The field is model-visible and
 * partly page-written: a member of the wrong type reads as absent, strings are clipped, nothing
 * throws.
 */
function renderedOf(result: unknown): {
  readonly words?: string;
  readonly resolve?: "held" | "page" | "server";
  readonly proves?: "served" | "repaired";
  readonly message?: string;
} | null {
  const rendered = record(record(result)?.rendered);
  const outcome = string(rendered?.outcome);
  if (rendered === null || outcome === undefined || !RENDERED_OUTCOMES.has(outcome)) return null;
  if (rendered.reason === "not-served") {
    const code = string(record(rendered.held)?.code);
    const message = string(record(rendered.held)?.message);
    return {
      words: code === undefined ? "not served" : `not served: ${clip(code, 48)}`,
      resolve: "held",
      ...(message === undefined ? {} : { message: clip(message, 240) }),
    };
  }
  const pages = rowsIn(rendered.pages);
  if (outcome === "failed") {
    const failure = pages.flatMap((page) => rowsIn(page.failures))[0];
    const component = string(failure?.component) ?? string(failure?.code);
    const entry = string(rowsIn(rendered.serverFailures)[0]?.entry);
    const where = component === undefined && entry !== undefined ? "server" : "page";
    const name = component ?? entry;
    return {
      words: name === undefined ? "the page failed" : `the ${where} failed: ${clip(name, 120)}`,
      resolve: where,
      proves: "served",
    };
  }
  // A save repairs a failed one only when a page reported on it with no failure (ruling O6), so
  // not after `failed`, `no-page`, `timeout` or `superseded`; a superseded save was not served.
  if (outcome === "not-observed") {
    const reason = rendered.reason;
    if (reason === "superseded") return {};
    const repaired =
      reason === "not-shown" ||
      reason === "still-loading" ||
      reason === "tracking-off" ||
      reason === "no-component";
    return { proves: repaired ? "repaired" : "served" };
  }
  return { proves: "repaired" };
}

function dryRunFacts(view: DryRunView): RowFacts {
  const detail = detailOf(unique(view.changed));
  switch (view.outcome) {
    case "previewed":
      return { sentence: "Previewed, nothing saved", detail, tone: "complete", hold: false };
    case "unchanged":
      return { sentence: "Preview: no change", detail, tone: "complete", hold: false };
    case "refused":
      return { sentence: "Preview refused", detail, tone: "failed", hold: false };
    case "ran":
      return { sentence: "Preview script failed", detail, tone: "failed", hold: false };
  }
}

const OBSERVATION_SENTENCES = {
  listed: "Listed source",
  searched: "Searched source",
} as const;

const APPLICATION_READS = new Set(["overview", "read", "listed", "references", "attachments"]);

type Decoder = (part: HelmToolCall) => RowFacts | null;
/** A decoder that reads held changes' endings, which arrive after its call finished. */
type EndingsDecoder = (part: HelmToolCall, endings: DependencyEndings) => RowFacts | null;

/**
 * A source-target result, or a writer's request refused before it reached a target: Pi's argument
 * check (a tool error whose text is the body, empty `details`) or the tool's own refusal (the body
 * in `details.result`). The refused request names no target, so it resolves by the call's
 * `target` argument (`markResolutions`).
 */
function targetDecoder(part: HelmToolCall): RowFacts | null {
  const row = mcpResultOf(part);
  const result = targetResultOf(row);
  if (result !== null)
    return targetFacts(
      part.toolName,
      result,
      part.toolName === "application_write" ? writeChanges(part.args, row) : undefined,
      undefined,
      revisionWords(part.args),
    );
  if (!WRITERS.has(part.toolName)) return null;
  const refused = row ?? refusedRequestOf(part);
  if (
    refused?.revision !== 1 ||
    refused.outcome !== "refused" ||
    !codedDiagnostics(refused.diagnostics)
  )
    return null;
  return {
    sentence: refusedSentence("Refused", refused),
    detail: null,
    tone: "error",
    hold: true,
    edit: { target: null, status: "refused", paths: [], resolve: "request", named: false },
  };
}

function observationDecoder(part: HelmToolCall): RowFacts | null {
  const view = observationOf(part);
  if (view === null) return null;
  if (view.outcome === "refused")
    return { sentence: "Could not read source", detail: null, tone: "failed", hold: false };
  if (view.outcome === "read") {
    const paths = unique(view.ranges.map((range) => range.path));
    return {
      sentence: paths.length === 0 ? "Read source" : `Read ${plural(paths.length, "file")}`,
      detail: detailOf(paths),
      tone: "complete",
      hold: false,
      reads: paths,
    };
  }
  return {
    sentence: OBSERVATION_SENTENCES[view.outcome],
    detail: null,
    tone: "complete",
    hold: false,
  };
}

/**
 * A read-only tool: its refusal is a refused read, which folds (ruling 12). `words` are the call's
 * verb, its past form and the object.
 */
function readDecoder(
  words: (part: HelmToolCall) => readonly [verb: string, past: string, object: string],
  outcomes: ReadonlySet<string>,
): Decoder {
  return (part) => {
    const [verb, past, object] = words(part);
    const row = mcpResultOf(part) ?? refusedRequestOf(part);
    if (row?.revision !== 1 || !codedDiagnostics(row.diagnostics)) return null;
    if (row.outcome === "refused")
      return {
        sentence: `Could not ${verb} ${object}`,
        detail: null,
        tone: "failed",
        hold: false,
      };
    return outcomes.has(String(row.outcome))
      ? { sentence: `${past} ${object}`, detail: null, tone: "complete", hold: false }
      : null;
  };
}

const applicationReadDecoder = readDecoder(
  () => ["read", "Read", "the application"],
  APPLICATION_READS,
);

/**
 * A catalog call's verb, past and running forms, and object; its subject follows (`subjectOf`):
 * "Read blueprint" and "CRUD". Null for any other tool.
 */
function catalogWords(
  part: HelmToolCall,
): readonly [verb: string, past: string, running: string, object: string] | null {
  switch (part.toolName) {
    case "template_search":
      return subjectOf(part).length === 0
        ? ["explore", "Explored", "Exploring", "the templates"]
        : ["search", "Searched", "Searching", "the templates"];
    case "template_read": {
      const template = record(record(part.args)?.template);
      const kind =
        template?.blueprint !== undefined
          ? "blueprint"
          : template?.recipe !== undefined
            ? "recipe"
            : "template";
      return ["read", "Read", "Reading", subjectOf(part).length === 0 ? `a ${kind}` : kind];
    }
    case "template_instance_list":
    case "assembly_list":
      return ["list", "Listed", "Listing", "the project's templates"];
    case "template_instance_read":
    case "assembly_read":
      return ["read", "Read", "Reading", "a template in the project"];
    default:
      return null;
  }
}

const catalogReadDecoder = readDecoder(
  (part) => {
    const [verb, past, , object] = catalogWords(part)!;
    return [verb, past, object];
  },
  new Set(["listed", "read"]),
);

function worse(a: Tone, b: Tone): Tone {
  const rank = { complete: 0, failed: 1, error: 2 } as const;
  return rank[a] >= rank[b] ? a : b;
}

function bashDecoder(part: HelmToolCall): RowFacts | null {
  const result = bashCardView(part).result;
  if (result.kind === "refused") {
    // A script with the accepted view is read-only: its refusal is a refused read (ruling 12).
    const read = record(part.args)?.view === "accepted";
    return {
      sentence: "Script refused",
      detail: detailOf(result.discardedPaths),
      tone: read ? "failed" : "error",
      hold: !read,
    };
  }
  if (result.kind !== "ran") return null;
  const { run } = result;
  const prefix =
    run.exitCode === 0 ? "Ran a script" : `Script exited with code ${String(run.exitCode)}`;
  // A failed script folds unless it lost writes (ruling 12).
  const lost = run.exitCode !== 0 && run.discardedPaths.length > 0;
  const own: Tone = run.exitCode === 0 ? "complete" : lost ? "error" : "failed";
  if (run.edit === null)
    return {
      sentence: prefix,
      detail: lost ? detailOf(run.discardedPaths) : null,
      tone: own,
      hold: lost,
    };
  const edit = targetFacts("bash", run.edit);
  return {
    ...edit,
    sentence: `${prefix}, ${lowerFirst(edit.sentence)}`,
    detail: edit.detail ?? (lost ? detailOf(run.discardedPaths) : null),
    tone: worse(own, edit.tone),
    hold: lost || edit.hold,
    prefix,
  };
}

/**
 * `get_guidance` and `explain_diagnostic`: a served value reads as read, a refusal (an unknown
 * topic, section or code included) as a failed read naming its codes.
 */
function servedDecoder(subject: string): Decoder {
  return (part) => {
    const row = mcpResultOf(part) ?? refusedRequestOf(part);
    if (row?.revision !== 1) return null;
    const failed = (codes: unknown): RowFacts => ({
      sentence: refusedSentence(`Could not read ${subject}`, { diagnostics: codes }),
      detail: null,
      tone: "failed",
      hold: false,
    });
    if (row.outcome === "refused")
      return codedDiagnostics(row.diagnostics) ? failed(row.diagnostics) : null;
    if (row.outcome !== "served" || record(row.value) === null) return null;
    return { sentence: `Read ${subject}`, detail: null, tone: "complete", hold: false };
  };
}

/**
 * What a call asked for, from complete arguments: `get_guidance`'s topic and section,
 * `explain_diagnostic`'s code, `template_search`'s query, `template_read`'s template name and
 * `load_tools`' groups.
 */
function subjectOf(part: HelmToolCall): readonly string[] {
  const args = record(part.args);
  if (args === null) return [];
  const template = record(args.template);
  const names: readonly unknown[] =
    part.toolName === "get_guidance"
      ? [args.topic, args.section]
      : part.toolName === "explain_diagnostic"
        ? [args.code]
        : part.toolName === "template_search"
          ? [args.query]
          : part.toolName === "template_read"
            ? template === null
              ? [args.template]
              : [...Object.values(template), record(template.project)?.export]
            : part.toolName === "load_tools" && Array.isArray(args.groups)
              ? [args.groups.filter((group) => typeof group === "string").join(", ")]
              : [];
  return names.flatMap((name) => {
    const text = string(name)?.trim();
    return text === undefined || text === "" ? [] : [text];
  });
}

/**
 * A coded refusal: the tool's own refused result, or a request refused before it ran (a non-error
 * result on patched Pi, an error holding the same JSON on unpatched Pi).
 */
function refusedRowOf(part: HelmToolCall): Record<string, unknown> | null {
  const row = mcpResultOf(part) ?? refusedRequestOf(part);
  return row?.outcome === "refused" && codedDiagnostics(row.diagnostics) ? row : null;
}

/** A refusal's facts: `lead`, then its codes; a failure that folds. */
const refusedFacts = (lead: string, refused: unknown): RowFacts => ({
  sentence: refusedSentence(lead, refused),
  detail: null,
  tone: "failed",
  hold: false,
});

function loadToolsDecoder(part: HelmToolCall): RowFacts | null {
  const refused = refusedRowOf(part);
  if (refused !== null) return refusedFacts("Could not load tools", refused);
  const view = loadedToolsOf(part);
  if (view === null) return null;
  const sentence =
    view.loaded.length === 0
      ? "Tools already loaded"
      : `Loaded ${view.loaded.length} tool${view.loaded.length === 1 ? "" : "s"}`;
  return { sentence, detail: null, tone: "complete", hold: false };
}

function cleanupDecoder(part: HelmToolCall): RowFacts | null {
  const row = mcpResultOf(part);
  if (row === null) return null;
  let result;
  try {
    result = ownDatabaseCleanupResultV1(row);
  } catch {
    return null;
  }
  const done = (sentence: string, tone: Tone, hold: boolean): RowFacts => ({
    sentence,
    detail: null,
    tone,
    hold,
  });
  switch (result.outcome) {
    case "confirmation-required":
      return done("Asked to confirm a database cleanup", "complete", true);
    case "waiting":
      return done("Cleaning up the database", "complete", true);
    case "completed":
      return done("Cleaned up the database", "complete", false);
    case "declined":
      return done("Database cleanup declined", "complete", false);
    case "unknown":
      return done("Outcome unknown when the call ended", "error", true);
    case "stale":
      return done("Database changed, nothing removed", "error", true);
    case "not-eligible":
    case "refused":
      return done(refusedSentence("Could not clean up", result), "error", true);
  }
}

/** A data tool's result: its own object, or a refused request that arrived as a tool error. */
function dataResultOf(part: HelmToolCall): Record<string, unknown> | null {
  const row = mcpResultOf(part) ?? refusedRequestOf(part);
  return row?.revision === 1 && (row.diagnostics === undefined || codedDiagnostics(row.diagnostics))
    ? row
    : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * A data read (`data_find`, `data_count`, `data_distinct`, `data_aggregate`): a refusal folds with a
 * failure colour (ruling 13). `fetched` says what was read.
 */
function dataReadDecoder(
  fetched: (row: Record<string, unknown>, part: HelmToolCall) => string | null,
): Decoder {
  return (part) => {
    const row = dataResultOf(part);
    if (row?.outcome === "refused")
      return {
        sentence: refusedSentence("Could not read rows", row),
        detail: null,
        tone: "failed",
        hold: false,
      };
    if (row?.outcome !== "fetched" || string(row.collection) === undefined) return null;
    const sentence = fetched(row, part);
    return sentence === null ? null : { sentence, detail: null, tone: "complete", hold: false };
  };
}

const dataFindDecoder = dataReadDecoder((row, part) => {
  const rows = Array.isArray(row.rows) ? row.rows.length : null;
  const total = count(row.rowCount);
  if (rows === null || total === null) return null;
  return record(part.args)?.wholeCells === true
    ? `Read ${plural(rows, "row")} whole in ${String(row.collection)}`
    : `Read ${String(rows)} of ${plural(total, "row")} in ${String(row.collection)}`;
});

function dataSchemaDecoder(part: HelmToolCall): RowFacts | null {
  const row = dataResultOf(part);
  if (row?.outcome === "refused")
    return {
      sentence: refusedSentence("Could not read the schema", row),
      detail: null,
      tone: "failed",
      hold: false,
    };
  if (row?.outcome !== "described") return null;
  const collection = string(row.collection);
  return {
    sentence:
      collection === undefined ? "Listed saved collections" : `Read the fields of ${collection}`,
    detail: null,
    tone: "complete",
    hold: false,
  };
}

/** `data_create`: a failure stays open (ruling 13). */
function dataCreateDecoder(part: HelmToolCall): RowFacts | null {
  const row = dataResultOf(part);
  switch (row?.outcome) {
    case "created": {
      const ids = Array.isArray(row.ids) ? row.ids.length : null;
      const collection = string(row.collection);
      return ids === null || collection === undefined
        ? null
        : {
            sentence: `Added ${plural(ids, "row")} to ${collection}`,
            detail: null,
            tone: "complete",
            hold: false,
          };
    }
    case "refused":
      return {
        sentence: refusedSentence("Could not add rows", row),
        detail: null,
        tone: "error",
        hold: true,
      };
    case "uncertain":
      return {
        sentence: "Outcome unknown when the call ended",
        detail: null,
        tone: "error",
        hold: true,
      };
    default:
      return null;
  }
}

/**
 * A `dependency_*` call's words for its result (`ACTIONS` holds its running verb): its verb forms,
 * and what an unchanged result says.
 */
interface DependencyWords {
  readonly done: string;
  /** "Could not {verb} zod". */
  readonly verb: string;
  /** "You declined {declined} zod". */
  readonly declined: string;
  /** "No change: zod {unchanged}". */
  readonly unchanged: string;
}

const DEPENDENCY_WORDS: Readonly<Record<string, DependencyWords>> = {
  dependency_add: {
    done: "Added",
    verb: "add",
    declined: "adding",
    unchanged: "already added",
  },
  dependency_remove: {
    done: "Removed",
    verb: "remove",
    declined: "removing",
    unchanged: "already removed",
  },
  dependency_update: {
    done: "Updated",
    verb: "update",
    declined: "updating",
    unchanged: "already up to date",
  },
};

/** The package a `dependency_*` call names; null for an update of every package. */
function dependencyName(part: HelmToolCall): string | null {
  const name = string(record(part.args)?.name)?.trim();
  return name === undefined || name === "" ? null : name;
}

/** What a `dependency_add` asked for beside its name, for the chip: its range and "dev". */
function dependencyDetail(part: HelmToolCall): string | null {
  if (part.toolName !== "dependency_add") return null;
  const args = record(part.args);
  const range = string(args?.range)?.trim();
  const words = range === undefined || range === "" ? [] : [range];
  if (args?.dev === true) words.push("dev");
  return words.length === 0 ? null : words.join(", ");
}

/**
 * What an accepted dependency change did, after its verb: an add names the version it locked
 * ("zod 3.23.8"), an update the version it moved to ("zod to 3.23.8"), and an update of every
 * package the direct packages that moved ("zod and tslib", "zod, tslib and 1 more"; "packages"
 * for none).
 */
function acceptedObject(
  toolName: string,
  name: string | null,
  changed: readonly DependencyVersionChangeV2[],
): string {
  if (name === null) {
    const only = changed.length === 1 ? changed[0]! : null;
    if (only !== null) return only.to === null ? only.name : `${only.name} to ${only.to}`;
    if (changed.length === 0) return "packages";
    const shown = changed.slice(0, NAMED_PACKAGES).map((row) => row.name);
    const more = changed.length - shown.length;
    return more === 0 ? shown.join(" and ") : `${shown.join(", ")} and ${String(more)} more`;
  }
  const to = changed.find((row) => row.name === name)?.to ?? null;
  if (to === null || toolName === "dependency_remove") return name;
  return toolName === "dependency_update" ? `${name} to ${to}` : `${name} ${to}`;
}

const NAMED_PACKAGES = 2;

/**
 * `dependency_add`, `dependency_remove`, `dependency_update`: the package from the call, the
 * outcome from the result. A refusal folds with a failure colour (the kept dependency files were
 * restored); a change waiting for a person stays open.
 */
function dependencyDecoder(part: HelmToolCall, endings: DependencyEndings): RowFacts | null {
  const words = DEPENDENCY_WORDS[part.toolName];
  if (words === undefined) return null;
  const name = dependencyName(part);
  const object = name ?? "packages";
  const refused = refusedRowOf(part);
  if (refused !== null) return refusedFacts(`Could not ${words.verb} ${object}`, refused);
  let result: DependencyChangeResultV2;
  try {
    result = ownDependencyChangeResultV2(mcpResultOf(part));
  } catch {
    return null;
  }
  // A held change that has since ended reads as its ending.
  const ending =
    result.outcome === "confirmation-required" ? endings.get(result.changeId) : undefined;
  const facts = (sentence: string, tone: Tone, hold = false): RowFacts => ({
    sentence,
    detail: dependencyDetail(part),
    tone,
    hold,
  });
  if (ending === "lost")
    return facts(
      `Asked to confirm ${plural(result.newPackages.length, "new package")}, no longer waiting`,
      "complete",
    );
  if (ending !== undefined) result = ending;
  switch (result.outcome) {
    case "accepted": {
      const warned = result.warnings.length;
      return facts(
        `${words.done} ${acceptedObject(part.toolName, name, result.changed)}${ending === undefined ? "" : ", you confirmed"}${warned === 0 ? "" : `, ${plural(warned, "warning")}`}`,
        "complete",
      );
    }
    case "unchanged":
      return facts(`No change: ${object} ${words.unchanged}`, "complete");
    case "confirmation-required":
      return {
        ...facts(
          `Asked to confirm ${plural(result.newPackages.length, "new package")}`,
          "complete",
          true,
        ),
        heldChange: result.changeId,
      };
    case "refused":
      return refusedFacts(`Could not ${words.verb} ${object}`, result);
    case "declined":
      return facts(`You declined ${words.declined} ${object}`, "complete");
    case "superseded":
      return facts("Replaced by a newer change", "complete");
    case "held":
      return refusedFacts(`${upperFirst(words.declined)} ${object} held`, result);
  }
}

/** A row hold tool's words for each outcome (`docs/specs/helm.md#panel-and-composer`). */
interface RowHoldWords {
  /** Before "n rows in collection". */
  readonly asked: string;
  readonly done: string;
  readonly declined: string;
  readonly waiting: string;
  readonly stale: string;
  readonly failed: string;
  /** After "No rows matched in collection, ". */
  readonly none: string;
}

const REMOVE_WORDS: RowHoldWords = {
  asked: "Delete",
  done: "Deleted",
  declined: "Declined deleting",
  waiting: "Deleting rows",
  stale: "Rows changed, not deleted",
  none: "nothing deleted",
  failed: "Could not delete rows",
};

const UPDATE_WORDS: RowHoldWords = {
  asked: "Change",
  done: "Changed",
  declined: "Declined changing",
  waiting: "Changing rows",
  stale: "Rows changed, nothing written",
  none: "nothing changed",
  failed: "Could not change rows",
};

/** A row hold's title, the sentence its row and card say once: "Change 2 rows in contacts". */
export function rowHoldTitle(
  scope: "row-remove" | "row-update",
  count: number,
  collection: string,
): string {
  const words = scope === "row-remove" ? REMOVE_WORDS : UPDATE_WORDS;
  return `${words.asked} ${plural(count, "row")} in ${collection}`;
}

/**
 * A row hold tool's result (`data_remove`, `data_update`). `confirmation-required` holds open, since the card does
 * the asking; every failure stays open (ruling 13). A request refused before reaching the hold is a
 * data tool refusal with no `operationId`.
 */
function rowHoldDecoder(words: RowHoldWords): Decoder {
  return (part) => {
    const row = dataResultOf(part);
    if (row === null) return null;
    const done = (sentence: string, tone: Tone, hold: boolean): RowFacts => ({
      sentence,
      detail: null,
      tone,
      hold,
    });
    if (row.outcome === "refused" && row.operationId === undefined)
      return done(refusedSentence(words.failed, row), "error", true);
    let result;
    try {
      result = ownDatabaseCleanupResultV1(row);
    } catch {
      return null;
    }
    const plan = result.preview?.plan;
    const pinned =
      plan !== undefined && isDatabaseCleanupRowPlanV1(plan)
        ? `${plural(plan.rows.length, "row")} in ${plan.collection}`
        : null;
    // A message the person typed while the call waited answered it: the row shows their words.
    if (result.reply !== undefined)
      return done(`You replied: ${result.reply}`, "complete", result.outcome !== "declined");
    switch (result.outcome) {
      case "confirmation-required":
        // The person's input, not a failure: the row holds open and asks like an open question.
        return pinned === null
          ? null
          : { ...done(`${words.asked} ${pinned}`, "complete", true), asks: true };
      case "completed": {
        if (result.matched === 0) {
          const collection = result.notices?.find(
            (notice) => notice.code === "KST_DATA_CHANGE_NO_MATCH",
          )?.params?.collection;
          return typeof collection === "string"
            ? done(`No rows matched in ${collection}, ${words.none}`, "complete", false)
            : null;
        }
        return pinned === null ? null : done(`${words.done} ${pinned}`, "complete", false);
      }
      case "declined":
        return pinned === null ? null : done(`${words.declined} ${pinned}`, "complete", false);
      case "waiting":
        return done(words.waiting, "complete", true);
      case "unknown":
        return done("Outcome unknown when the call ended", "error", true);
      case "stale":
        return done(words.stale, "error", true);
      case "not-eligible":
      case "refused":
        return done(refusedSentence(words.failed, result), "error", true);
    }
  };
}

/** What a KST_APP_OBSERVATION_UNAVAILABLE refusal's `reason` tells the person, after "Could not use the app: ". */
const APP_REFUSAL_WORDS: Readonly<Record<AppRequestRefusalV1, string>> = {
  arguments: "invalid arguments",
  "app-use-off": "turned off for this chat",
  "app-detached": "no tab with the app",
  "tab-busy": "the tab was busy",
  "app-timeout": "the tab did not answer in time",
  "stopped-by-user": "stopped on the tab",
  "interrupted-by-user": "user input in the app ended an earlier request",
};

/** How a request that answered an observation ended, after its route; nothing when it ran to its end. */
const APP_ENDING_WORDS: Readonly<Record<AppRequestEndingV1, string>> = {
  completed: "",
  "document-replaced": ", page replaced",
  "interrupted-by-user": ", interrupted by user input",
};

const keyOf = <T extends string>(table: Readonly<Record<T, string>>, key: unknown): key is T =>
  typeof key === "string" && Object.hasOwn(table, key);

/** A step's verb in the row's step list. */
const APP_STEP_WORDS: Readonly<Record<AppStepKindV1, string>> = {
  click: "Click",
  hover: "Hover",
  fill: "Fill",
  select: "Select in",
  check: "Check",
  press: "Press",
  submit: "Submit",
  navigate: "Open",
  back: "Back",
  forward: "Forward",
  scroll: "Scroll to",
};

/** How a step ended, after its verb and target. */
const APP_STEP_OUTCOME_WORDS: Readonly<Record<AppStepResultV1["outcome"], string>> = {
  ok: "done",
  "target-not-found": "no target by that name",
  "target-ambiguous": "several targets by that name",
  "target-stale": "target no longer on the page",
  "target-hidden": "target hidden",
  "target-disabled": "target disabled",
  "target-covered": "target covered",
  "step-invalid": "not possible on this target",
  "navigate-refused": "would leave the site, refused",
};

/** What ended an act while a step ran (`stepRunning`), by the ending or the refusal's reason. */
const APP_STEP_RUNNING_WORDS: Readonly<Record<string, string>> = {
  "document-replaced": "the page reloaded during it",
  "app-detached": "the tab lost the app during it",
  "app-timeout": "the request timed out or was cancelled during it",
  "stopped-by-user": "stopped on the tab during it",
};

/**
 * An act's step lines, when the request ended: each reported step's verb, its target's name (else
 * what the call's arguments named: the key, the route, the name, the handle) and its outcome ("no
 * change seen" after one whose app showed no reaction), then the step
 * that was running when `ending` (the ending or the refusal's reason) ended the request. Null when
 * the result reports no steps or its steps do not decode; they are partly page-written, so names
 * are clipped.
 */
function appStepLines(
  part: HelmToolCall,
  row: Record<string, unknown>,
  ending: string,
): readonly string[] | null {
  if (part.toolName !== "app_act" || row.steps === undefined) return null;
  let steps: readonly AppStepResultV1[];
  try {
    steps = ownAppStepResultsV1(row.steps);
  } catch {
    return null;
  }
  const asked = record(part.args)?.steps;
  const askedAt = (index: number) =>
    Array.isArray(asked) ? record(asked[index] as unknown) : null;
  const subject = (kind: AppStepKindV1, index: number, target: string | undefined): string => {
    if (target !== undefined && target !== "")
      return `${APP_STEP_WORDS[kind]} "${clip(target, 60)}"`;
    const args = askedAt(index);
    const asked = string(args?.name);
    if (kind !== "press" && asked !== undefined && asked !== "")
      return `${APP_STEP_WORDS[kind]} "${clip(asked, 60)}"`;
    const named =
      kind === "press"
        ? string(args?.key)
        : kind === "navigate"
          ? clip(string(args?.route) ?? "", 80)
          : typeof args?.t === "number"
            ? `target ${String(args.t)}`
            : undefined;
    return named === undefined || named === ""
      ? APP_STEP_WORDS[kind]
      : `${APP_STEP_WORDS[kind]} ${named}`;
  };
  const lines = steps.map((step, index) => {
    const outcome =
      step.outcome === "ok" && step.settled === false
        ? `done, not settled (${(step.pending ?? []).join(", ")})`
        : step.outcome === "target-covered" && step.detail !== undefined
          ? `target ${clip(step.detail, 120)}`
          : step.detail === APP_STALE_LIST_DETAIL
            ? "not run, the call named an older observation"
            : step.detail === APP_STEP_UNSETTLED_FIRST_NAME_DETAIL
              ? "not run, the page was still loading"
              : APP_STEP_OUTCOME_WORDS[step.outcome];
    const unseen = step.reactionSeen === false ? ", no change seen" : "";
    const ended = step.detail === APP_STEP_UNSETTLED_NAME_DETAIL ? "; later steps did not run" : "";
    return `${subject(step.kind, index, step.target)}: ${outcome}${unseen}${ended}`;
  });
  const running = row.stepRunning;
  if (typeof running === "number" && running === steps.length) {
    const kind = askedAt(running)?.kind;
    if (keyOf(APP_STEP_WORDS, kind))
      lines.push(
        `${subject(kind, running, undefined)}: ${
          APP_STEP_RUNNING_WORDS[ending] ?? "the request ended during it"
        }`,
      );
  }
  return lines.length === 0 ? null : lines;
}

/**
 * An `app_observe` or `app_act` call's `intent` from its arguments, on one line and cut as the host
 * cuts it (`APP_INTENT_MAX_CHARS` code points, an ellipsis as the last); null for another tool, or
 * without one. The arguments are the model's, not the host's checked request.
 */
function appIntentOf(part: HelmToolCall): string | null {
  if (part.toolName !== "app_observe" && part.toolName !== "app_act") return null;
  const intent = string(record(part.args)?.intent)
    ?.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  if (intent === undefined || intent === "") return null;
  const chars = Array.from(intent);
  return chars.length <= APP_INTENT_MAX_CHARS
    ? intent
    : `${chars.slice(0, APP_INTENT_MAX_CHARS - 1).join("")}${ellipsis}`;
}

/**
 * `app_observe` or `app_act` (`AppRequestResultV1`): the call's intent, the route the tab ended
 * on and how the request ended ("Check the list on /tasks, page replaced"); a refusal names its
 * KST_APP_OBSERVATION_UNAVAILABLE reason and folds with a failure colour, as a refused read does. The result is partly
 * page-written: routes are clipped, and a member of the wrong type leaves the row undecoded.
 */
function appDecoder(part: HelmToolCall): RowFacts | null {
  const row = mcpResultOf(part) ?? refusedRequestOf(part);
  if (row === null) return null;
  if (row.outcome === "refused") {
    const [diagnostic] = diagnosticsOf(row);
    if (diagnostic?.code === "KST_SOURCE_REQUEST_INVALID")
      return refusedFacts("Could not use the app", row);
    const reason = record(record(diagnostic?.repair)?.params)?.reason;
    if (diagnostic?.code !== "KST_APP_OBSERVATION_UNAVAILABLE" || !keyOf(APP_REFUSAL_WORDS, reason))
      return null;
    const steps = appStepLines(part, row, reason);
    return {
      sentence: `Could not use the app: ${APP_REFUSAL_WORDS[reason]}`,
      detail: null,
      tone: "failed",
      hold: false,
      ...(steps === null ? {} : { steps }),
    };
  }
  const route = string(record(row.page)?.route);
  if (row.outcome !== "ok" || route === undefined) return null;
  if (!keyOf(APP_ENDING_WORDS, row.ended)) return null;
  const lead = part.toolName === "app_act" ? "Used the app on" : "Observed route";
  const badge = clip(route, 80);
  const steps = appStepLines(part, row, row.ended);
  const intent = appIntentOf(part);
  return {
    sentence: `${intent === null ? lead : `${intent} on`} ${badge}${APP_ENDING_WORDS[row.ended]}`,
    detail: null,
    tone: "complete",
    hold: false,
    ...(badge === "" ? {} : { badge, route }),
    ...(badge === "" || intent === null ? {} : { intent }),
    ...(steps === null ? {} : { steps }),
  };
}

/**
 * A question tool's refusal, as `lead` and its codes: the bridge's refusal of its arguments, or the
 * handler's coded error (`ProgramQuestionError`), an error whose body is `{reason: "KST_…", message}`.
 */
function questionRefusedFacts(lead: string, part: HelmToolCall): RowFacts | null {
  const refused = refusedRowOf(part);
  if (refused !== null) return refusedFacts(lead, refused);
  if (part.status !== "error") return null;
  const body = mcpResultOf(part) ?? mcpObjectOf(resultOf(part));
  const code = string(body?.reason);
  const message = string(body?.message);
  return code?.startsWith("KST_") === true && message !== undefined
    ? refusedFacts(lead, { diagnostics: [{ code, message }] })
    : null;
}

/**
 * `ask_questions` answered or skipped (`ChoicesQuestionResult`), or its arguments refused; a typed
 * reply reads as the person's words before any decoder (`questionReplyOf`). The answers give an
 * answered call's count: the service holds them equal in number to the questions.
 */
function askQuestionsDecoder(part: HelmToolCall): RowFacts | null {
  const refused = questionRefusedFacts("Could not ask", part);
  if (refused !== null) return refused;
  const row = mcpResultOf(part);
  const answered =
    row?.status === "answered" && Array.isArray(row.answers) ? row.answers.length : null;
  if (answered === null && row?.status !== "skipped") return null;
  const asked = questionCount(part);
  const words = `Asked ${questionWords(answered ?? asked ?? 1)}`;
  return {
    sentence: answered === null ? `${words}, skipped` : words,
    detail: null,
    tone: "complete",
    hold: false,
    // The row's answer summary reads the call's questions; without them the result shows instead.
    ...(answered !== null && asked === null ? { undecoded: true as const } : {}),
  };
}

/**
 * `await_program` answered, cancelled or refused (`ProgramQuestionResult`), or its arguments refused;
 * a typed reply reads as the person's words before any decoder (`questionReplyOf`).
 */
function awaitProgramDecoder(part: HelmToolCall): RowFacts | null {
  const lead = "Could not ask with a program";
  const refused = questionRefusedFacts(lead, part);
  if (refused !== null) return refused;
  const row = mcpResultOf(part);
  // Its template form was not created.
  if (row?.status === "refused" && codedDiagnostics(row.diagnostics))
    return refusedFacts(lead, row);
  const asked = "Asked with a program";
  if (row?.status === "answered")
    // The answer's value is the program's own, which no row reads: the result stays on show.
    return { sentence: asked, detail: null, tone: "complete", hold: false, undecoded: true };
  if (row?.status !== "cancelled") return null;
  // A form that failed asked nothing and nobody cancelled it: a refusal, with the code it carries.
  if (row.reason === "form-failed") return refusedFacts(lead, { diagnostics: [row.diagnostic] });
  return { sentence: `${asked}, cancelled`, detail: null, tone: "complete", hold: false };
}

/** The live roster's decoders. A tool listed here whose final result does not decode stays open (plan section 4). */
const DECODERS: ReadonlyMap<string, Decoder> = new Map<string, Decoder>([
  ["ask_questions", askQuestionsDecoder],
  ["await_program", awaitProgramDecoder],
  ["apply_patch", targetDecoder],
  ["source_edit", targetDecoder],
  ["accept_draft", targetDecoder],
  ["discard_draft", targetDecoder],
  ["application_write", targetDecoder],
  ["source_list", observationDecoder],
  ["source_read", observationDecoder],
  ["source_search", observationDecoder],
  ["application_read", applicationReadDecoder],
  ["template_search", catalogReadDecoder],
  ["template_read", catalogReadDecoder],
  ["template_instance_list", catalogReadDecoder],
  ["template_instance_read", catalogReadDecoder],
  ["assembly_list", catalogReadDecoder],
  ["assembly_read", catalogReadDecoder],
  ["bash", bashDecoder],
  ["get_guidance", servedDecoder("guidance")],
  ["explain_diagnostic", servedDecoder("a diagnostic")],
  ["load_tools", loadToolsDecoder],
  ["cleanup_database", cleanupDecoder],
  ["data_create", dataCreateDecoder],
  ["data_schema", dataSchemaDecoder],
  ["data_find", dataFindDecoder],
  ["data_count", dataReadDecoder((row) => `Counted ${String(row.collection)}`)],
  [
    "data_distinct",
    dataReadDecoder((row, part) => {
      const field = string(record(part.args)?.field);
      return field === undefined
        ? `Read values in ${String(row.collection)}`
        : `Read values of ${field} in ${String(row.collection)}`;
    }),
  ],
  ["data_aggregate", dataReadDecoder((row) => `Summarized ${String(row.collection)}`)],
  ["data_remove", rowHoldDecoder(REMOVE_WORDS)],
  ["data_update", rowHoldDecoder(UPDATE_WORDS)],
  ["app_observe", appDecoder],
  ["app_act", appDecoder],
]);

/** Decoders whose facts can change after the call finished: `rowFacts` never keeps theirs. */
const ENDINGS_DECODERS: ReadonlyMap<string, EndingsDecoder> = new Map([
  ["dependency_add", dependencyDecoder],
  ["dependency_remove", dependencyDecoder],
  ["dependency_update", dependencyDecoder],
]);

/**
 * The source-target result a call carries: a `bash` run's edit, a `recover_write`'s recovered
 * mutation (the save it was), or the call's own; null when it carries none.
 */
export function callTargetResult(part: HelmToolCall): SourceTargetResultV1 | null {
  if (part.toolName === "bash") {
    const result = bashCardView(part).result;
    return result.kind === "ran" ? result.run.edit : null;
  }
  const row = mcpResultOf(part);
  return targetResultOf(row?.outcome === "recovered" ? record(row.result) : row);
}

/** A final call's facts. A result that does not decode reads the tool name and status (ruling 3). */
function finalFacts(part: HelmToolCall, endings: DependencyEndings): RowFacts {
  // A question the person answered by typing: the row shows their words.
  const reply = questionReplyOf(part);
  if (reply !== null)
    return { sentence: `You replied: ${reply}`, detail: null, tone: "complete", hold: false };
  // A write the Pi bridge answered unsent while a stop fences mutation: no host result to decode.
  if (part.status === "error" && record(detailsOf(part))?.notSent === SOURCE_MUTATION_STOPPED_V1)
    return {
      sentence: "Not sent: writes stopped after a system fault",
      detail: null,
      tone: "failed",
      hold: false,
    };
  const dryRun = dryRunOf(part);
  const readsEndings = ENDINGS_DECODERS.get(part.toolName);
  const decoder: Decoder | undefined =
    readsEndings === undefined
      ? DECODERS.get(part.toolName)
      : (call) => readsEndings(call, endings);
  const decoded =
    dryRun !== null
      ? dryRunFacts(dryRun)
      : decoder !== undefined
        ? decoder(part)
        : // Any other tool whose result is a source-target result reads as one.
          ((): RowFacts | null => {
            const result = callTargetResult(part);
            if (result === null) return null;
            // One that names its single `path` and no `paths` (`attachment_save`) names that file.
            const row = part.toolName === "bash" ? null : mcpResultOf(part);
            const source = row?.outcome === "recovered" ? record(row.result) : row;
            const path = string(source?.path);
            return (result.paths ?? []).length === 0 && path !== undefined && path !== ""
              ? targetFacts(part.toolName, { ...result, paths: [path] }, undefined, true)
              : targetFacts(part.toolName, result);
          })();
  if (decoded !== null)
    // A tool error stays open unless its decoded result is a routine failure that folds.
    return part.status === "error" && decoded.tone !== "failed"
      ? { ...decoded, tone: "error", hold: true }
      : decoded;
  // A refusal of a tool with no decoder of its own (its arguments, before it ran) names its codes.
  const refused = decoder === undefined ? refusedRowOf(part) : null;
  if (refused !== null)
    return {
      sentence: refusedSentence(`${part.toolName} refused`, refused),
      detail: null,
      tone: "failed",
      hold: false,
    };
  // A tool error with nothing to decode (a thrown error's text) folds in the failure tone; one that
  // needs the person decodes above. A summary-only nested call has no result to decode; that is not
  // a result that failed to.
  const failed = part.status === "error";
  return {
    sentence: `${part.toolName} ${part.status}`,
    detail: null,
    tone: failed ? "failed" : "complete",
    hold: !failed && decoder !== undefined && part.result !== undefined,
    undecoded: true,
  };
}

const NAMED_PATHS = 2;

/** Names paths within a budget of two, then "and n more", or counts them once it is spent. */
function pathWords(paths: readonly string[], budget: { left: number }): string {
  if (paths.length <= budget.left) {
    budget.left -= paths.length;
    return names(paths);
  }
  if (budget.left === 0) return plural(paths.length, "file");
  const shown = paths.slice(0, budget.left);
  budget.left = 0;
  return `${names(shown)} and ${String(paths.length - shown.length)} more`;
}

/** The verb and object a running call's label uses (ruling 16): what was attempted, no result. */
const ACTIONS: Readonly<Record<string, readonly [verb: string, object: string]>> = {
  source_read: ["Reading", "source"],
  source_list: ["Listing", "source"],
  source_search: ["Searching", "source"],
  source_edit: ["Editing", "source"],
  apply_patch: ["Patching", "source"],
  accept_draft: ["Saving", "the draft"],
  discard_draft: ["Discarding", "the draft"],
  application_read: ["Reading", "the application"],
  application_write: ["Changing", "the application"],
  bash: ["Running", "a script"],
  get_guidance: ["Reading", "guidance"],
  load_tools: ["Loading", "tools"],
  explain_diagnostic: ["Reading", "a diagnostic"],
  cleanup_database: ["Cleaning up", "the database"],
  data_create: ["Adding", "rows"],
  data_schema: ["Reading", "the schema"],
  data_find: ["Reading", "rows"],
  data_count: ["Counting", "rows"],
  data_distinct: ["Reading", "values"],
  data_aggregate: ["Summarizing", "rows"],
  data_update: ["Asking to change", "rows"],
  data_remove: ["Asking to delete", "rows"],
  app_observe: ["Using", "the app"],
  app_act: ["Using", "the app"],
  attachment_save: ["Saving", "an attachment"],
  ask_questions: ["Asking", "a question"],
  await_program: ["Asking with", "a program"],
  dependency_add: ["Adding", "a package"],
  dependency_remove: ["Removing", "a package"],
  dependency_update: ["Updating", "packages"],
};

/** How many questions an `ask_questions` call's complete arguments list; null while they do not. */
function questionCount(part: HelmToolCall): number | null {
  const questions = record(part.args)?.questions;
  return Array.isArray(questions) ? questions.length : null;
}

const questionWords = (count: number): string =>
  count === 1 ? "a question" : plural(count, "question");

const PATCH_HEADER = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

/**
 * Paths a call's arguments name: its complete arguments', or while they stream the files a
 * `source_edit` or an `apply_patch` has named so far (`streamedArgs`).
 */
function requestedPaths(part: HelmToolCall): readonly string[] {
  const args = record(part.args);
  if (args === null)
    return part.toolName === "source_edit" || part.toolName === "apply_patch"
      ? unique(streamedArgs(part).paths)
      : [];
  const listed = (rows: unknown): readonly string[] =>
    Array.isArray(rows) ? rows.flatMap((row) => string(record(row)?.path) ?? []) : [];
  switch (part.toolName) {
    case "source_read":
      return unique(listed(args.selections));
    case "source_edit":
      return unique(listed(args.files));
    case "attachment_save": {
      const path = string(args.path);
      return path === undefined || path === "" ? [] : [path];
    }
    case "apply_patch": {
      const patch = string(args.patch);
      return patch === undefined
        ? []
        : unique([...patch.matchAll(PATCH_HEADER)].map((match) => match[1]!.trim()));
    }
    default:
      return [];
  }
}

/**
 * `TC:389-406`: a verb from the tool name and paths from complete arguments (a streaming
 * `source_edit`'s or `apply_patch`'s from those it named so far, `streamedArgs`), or `Running x`.
 */
function actionLabel(part: HelmToolCall): {
  readonly label: string;
  readonly paths: readonly string[];
} {
  const catalog = catalogWords(part);
  if (catalog !== null) return { label: `${catalog[2]} ${catalog[3]}`, paths: [] };
  const action = ACTIONS[part.toolName];
  if (action === undefined)
    return { label: `Running ${part.toolName.replaceAll("_", " ")}`, paths: [] };
  const paths = requestedPaths(part);
  const verb = record(part.args)?.dryRun === true ? "Previewing" : action[0];
  // Files are counted, as in the finished row (an attachment is named); the opened row names them.
  // Questions are counted once the arguments list them.
  const asked = part.toolName === "ask_questions" ? questionCount(part) : null;
  // A dependency call names its package once the arguments are complete.
  const dependency = DEPENDENCY_WORDS[part.toolName] === undefined ? null : dependencyName(part);
  const object =
    asked !== null
      ? questionWords(asked)
      : dependency !== null
        ? dependency
        : paths.length === 0
          ? action[1]
          : part.toolName === "attachment_save"
            ? names(paths)
            : plural(paths.length, "file");
  return { label: `${verb} ${object}`, paths };
}

/**
 * A writer running reads as its save will: its revision title, else an `application_write`'s
 * operations ("Creating recipe CRUD…"), else `label` ("Editing 2 files…"), with the line under it
 * as a save's (`descriptionOf`). Its result then confirms or corrects it. While its arguments
 * stream, the title and description they gave so far stand in (`streamedArgs`), the label
 * counts the files named so far, and an `application_write` reads as the operations closed so far.
 */
function runningWrite(
  part: HelmToolCall,
  label: string,
  paths: readonly string[],
  revision: RevisionWords,
): ToolRowView {
  const streamed =
    part.toolName === "application_write" && part.args === undefined
      ? streamedArgs(part).operations
      : undefined;
  const doing =
    part.toolName !== "application_write"
      ? label
      : part.args !== undefined
        ? doingOf(part.args)
        : streamed !== undefined && streamed.length > 0
          ? streamedDoing(streamed)
          : label;
  const description = descriptionOf(revision, doing);
  return {
    label: revision.title ?? `${doing}${ellipsis}`,
    detail: detailOf(paths),
    named: revision.title === null && paths.length > 0,
    decoded: true,
    state: "running",
    ...(description === undefined ? {} : { description }),
  };
}

/** What an `application_write` with `args` is doing: "Creating recipe CRUD, adding field x". */
function doingOf(args: unknown): string {
  return upperFirst(writeChanges(args, undefined).map(progressiveWords).join(", "));
}

/**
 * A streaming `application_write`'s doing, made once per closed-operations array: the scan makes a
 * new array only when an operation closes, so a delta inside an operation reads the cache.
 */
const streamedDoings = new WeakMap<readonly unknown[], string>();

function streamedDoing(operations: readonly unknown[]): string {
  let doing = streamedDoings.get(operations);
  if (doing === undefined) {
    doing = doingOf({ operations });
    streamedDoings.set(operations, doing);
  }
  return doing;
}

/**
 * The sentence covers the paths in `detail`: a read, save or draft counting them; or the
 * detail is an open `held` row's message, not paths.
 */
function namesDetail(facts: RowFacts): boolean {
  return (
    facts.edit?.resolve === "held" ||
    (facts.reads?.length ?? 0) > 0 ||
    (facts.edit?.named === true && facts.edit.paths.length > 0)
  );
}

function composeView(
  part: HelmToolCall,
  facts: RowFacts | null,
  live: boolean,
  resolution: RowResolution | null,
): ToolRowView {
  const view = composeSentence(part, facts, live, resolution);
  const subject = subjectOf(part);
  return subject.length === 0 ? view : { ...view, subject };
}

function composeSentence(
  part: HelmToolCall,
  facts: RowFacts | null,
  live: boolean,
  resolution: RowResolution | null,
): ToolRowView {
  if (facts === null) {
    // `TC:915-923`: not done is active while the turn runs, else interrupted.
    const { label, paths } = actionLabel(part);
    const running = live && !isStopped(part);
    if (running && WRITERS.has(part.toolName)) {
      if (part.args !== undefined)
        return runningWrite(part, label, paths, revisionWords(part.args));
      const streamed = streamedArgs(part);
      if (streamed.title !== null || paths.length > 0 || streamed.operations.length > 0)
        return runningWrite(part, label, paths, streamed);
    }
    // An app call says what it is for: "Using the app: {intent}".
    const intent = appIntentOf(part);
    const said = intent === null ? label : `${label}: ${intent}`;
    return {
      label: running
        ? intent === null
          ? `${label}${ellipsis}`
          : said
        : `Stopped ${lowerFirst(said)}`,
      detail: detailOf(paths),
      named: paths.length > 0,
      decoded: true,
      state: running ? "running" : "interrupted",
    };
  }
  const decoded = facts.undecoded !== true;
  const resolve = facts.edit?.resolve ?? null;
  if (resolution !== null && resolve !== null) {
    if (resolve === "drafted")
      return resolution === "resolved"
        ? {
            label: facts.sentence.replace(/, not saved$/, ", later saved"),
            detail: facts.detail,
            named: namesDetail(facts),
            decoded,
            state: "complete",
          }
        : {
            label: facts.sentence,
            detail: facts.detail,
            named: namesDetail(facts),
            decoded,
            state: "complete",
          };
    const [lead, done] =
      resolve === "held"
        ? ["Not served", "later served"]
        : resolve === "page" || resolve === "server"
          ? [`Failed on the ${resolve}`, "later repaired"]
          : ["Refused", "later saved"];
    const words = `${lead}, ${resolution === "resolved" ? done : "still working"}`;
    return {
      label: facts.prefix === undefined ? words : `${facts.prefix}, ${lowerFirst(words)}`,
      // A hold's message is the detail only while the row is open; then its paths are.
      detail: resolve === "held" ? detailOf(facts.edit?.paths ?? []) : facts.detail,
      named: false,
      decoded,
      state: resolution,
    };
  }
  return {
    label: facts.sentence,
    detail: facts.detail,
    named: namesDetail(facts),
    decoded,
    state: facts.tone,
    ...(facts.badge === undefined ? {} : { badge: facts.badge }),
    ...(facts.route === undefined ? {} : { route: facts.route }),
    ...(facts.intent === undefined ? {} : { intent: facts.intent }),
    ...(facts.steps === undefined ? {} : { steps: facts.steps }),
    ...(facts.description === undefined ? {} : { description: facts.description }),
    ...(facts.heldChange === undefined ? {} : { heldChange: facts.heldChange }),
  };
}

/** The facts of a call with a final result; null for a call that has none. */
function rowFacts(part: HelmToolCall, endings: DependencyEndings = NO_ENDINGS): RowFacts | null {
  if (!hasFinalResult(part)) return null;
  if (ENDINGS_DECODERS.has(part.toolName)) return finalFacts(part, endings);
  let facts = finishedFacts.get(part);
  if (facts === undefined) finishedFacts.set(part, (facts = finalFacts(part, endings)));
  return facts;
}

/**
 * Each finished call's facts. The reducer freezes a part and keeps it by identity, so a streamed
 * delta that re-creates the live turn decodes none of its finished calls again.
 */
const finishedFacts = new WeakMap<HelmToolCall, RowFacts>();

/** One call as a row: its sentence, the paths it named and its display state. */
export function toolRowView(part: HelmToolCall, context: ToolRowContext = {}): ToolRowView {
  return composeView(part, rowFacts(part), context.live ?? true, context.resolution ?? null);
}

/**
 * What a running writer's arguments streamed so far: a `source_edit`'s or an `apply_patch`'s files,
 * the closed ones and the one streaming (`streamedArgs`), or an `application_write`'s closed
 * operations, one sentence each ("Creating recipe CRUD"), consecutive equal ones merged
 * ("Changing the application ×3").
 */
export type RowStream =
  | {
      readonly kind: "files";
      readonly sections: readonly StreamedSection[];
      readonly open: StreamedSection | null;
    }
  | { readonly kind: "operations"; readonly lines: readonly string[] };

/** Each streamed state's row stream, so an unchanged state gives the same object. */
const rowStreams = new WeakMap<object, RowStream>();

/** One sentence per operation, consecutive equal ones merged. */
function operationLines(operations: readonly unknown[]): readonly string[] {
  const lines: string[] = [];
  let last = "";
  let repeats = 0;
  for (const operation of operations) {
    const line = upperFirst(
      progressiveWords(operationWords(record(operation) ?? {}) ?? CHANGE_APPLICATION),
    );
    if (line === last) {
      repeats += 1;
      lines[lines.length - 1] = `${line} ×${String(repeats)}`;
    } else {
      lines.push(line);
      last = line;
      repeats = 1;
    }
  }
  return lines;
}

/**
 * The stream a running writer's row shows (`ActivityRow.stream`): a call still streaming its
 * arguments once they name a file or close an operation; null otherwise.
 */
function rowStream(part: HelmToolCall, facts: RowFacts | null, live: boolean): RowStream | null {
  if (facts !== null || !live || isStopped(part) || part.args !== undefined) return null;
  if (part.toolName === "application_write") {
    const { operations } = streamedArgs(part);
    if (operations.length === 0) return null;
    const known = rowStreams.get(operations);
    if (known !== undefined) return known;
    const stream: RowStream = { kind: "operations", lines: operationLines(operations) };
    rowStreams.set(operations, stream);
    return stream;
  }
  if (part.toolName !== "source_edit" && part.toolName !== "apply_patch") return null;
  const streamed = streamedArgs(part);
  if (streamed.sections.length === 0 && streamed.open?.path == null) return null;
  const known = rowStreams.get(streamed);
  if (known !== undefined) return known;
  const stream: RowStream = { kind: "files", sections: streamed.sections, open: streamed.open };
  rowStreams.set(streamed, stream);
  return stream;
}

// ---------------------------------------------------------------------------------------------
// Thinking
// ---------------------------------------------------------------------------------------------

/**
 * A thinking part's text as its leading heading lines and the text after them. Some models send
 * only a short bold line per thought ("**Reviewing labels**"), which names the step. A heading
 * still streaming ("**Review") is neither yet.
 */
export function thoughtOf(
  text: string,
  final: boolean,
): { readonly headings: readonly string[]; readonly body: string } {
  const headings: string[] = [];
  let rest = text.trim();
  for (;;) {
    const match = /^\*\*([^*\n]+)\*\*[ \t]*(?:\n\s*|$)/u.exec(rest);
    if (match === null) break;
    headings.push(match[1]!.replaceAll("`", "").trim());
    rest = rest.slice(match[0].length);
  }
  return { headings, body: !final && /^\*{1,2}[^*\n]*\*?$/u.test(rest) ? "" : rest };
}

// ---------------------------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------------------------

/** One tool call of a turn. */
export interface ActivityRow {
  /** The call's id: the key a row list uses. */
  readonly toolCallId: string;
  readonly part: HelmToolPart | HelmNestedToolCall;
  readonly view: ToolRowView;
  /** Never folds: it or one of its nested calls holds open (plan section 4, Open rows). */
  readonly open: boolean;
  /**
   * What a running writer's arguments streamed so far, which its row shows opened while they
   * stream (`rowStream`); null for any other row and once its arguments are complete.
   */
  readonly stream: RowStream | null;
  /** An open question asks on this call or a nested one. */
  readonly question: boolean;
  /**
   * It or a nested call holds the person's input: an open question (a preview's answer form
   * among them), or a misfit or rename confirmation not yet resolved.
   */
  readonly input: boolean;
  /** Rows of its nested calls, in order. */
  readonly nested: readonly ActivityRow[];
}

/**
 * One item of a turn after its first bubble, in transcript order. `fold`: hidden while the
 * turn's card is collapsed; everything else (open rows, the items outside the fold, and every
 * item before the card or in a turn without one) always shows. `key` is unique within the
 * conversation.
 */
export type ActivityEntry =
  /** A tool call; it folds unless `row.open`. */
  | {
      readonly kind: "row";
      readonly key: string;
      readonly fold: boolean;
      readonly row: ActivityRow;
    }
  /** Text before the final answer; it folds when it follows the card's place. */
  | {
      readonly kind: "text";
      readonly key: string;
      readonly fold: boolean;
      readonly messageKey: string;
      readonly part: HelmTextPart;
    }
  | {
      readonly kind: "thinking";
      readonly key: string;
      readonly fold: boolean;
      readonly messageKey: string;
      readonly part: HelmThinkingPart;
    }
  | {
      readonly kind: "image";
      readonly key: string;
      readonly fold: boolean;
      readonly messageKey: string;
      readonly part: HelmImagePart;
    }
  /** An assistant content block of an unknown type. */
  | {
      readonly kind: "unknown";
      readonly key: string;
      readonly fold: false;
      readonly messageKey: string;
      readonly part: HelmUnknownPart;
    }
  /** An assistant message's stop line (`stopNotes`); it holds open. */
  | {
      readonly kind: "stop";
      readonly key: string;
      readonly fold: false;
      readonly message: HelmAssistantMessage;
      readonly note: StopNote;
    }
  /** A user message that continued the turn (a steer, or a message before any answer). */
  | {
      readonly kind: "bubble";
      readonly key: string;
      readonly fold: false;
      readonly message: HelmUserMessage;
    }
  /** A recorded classifier turn; `open` when its form is the conversation's open question. */
  | {
      readonly kind: "classifier";
      readonly key: string;
      readonly fold: false;
      readonly message: HelmCustomMessage;
      readonly record: HelmClassifierRecordV1;
      readonly open: boolean;
    }
  /** A compaction or branch summary, a custom message, an unmatched tool result, or another role. */
  | {
      readonly kind: "message";
      readonly key: string;
      readonly fold: false;
      readonly message:
        | HelmCustomMessage
        | HelmSummaryMessage
        | HelmToolResultMessage
        | HelmOtherMessage;
    };

/** The card's icon, first match wins (plan section 4, State icon; `BD:831-847`). */
export type ActivityIcon = "question" | "live" | "stopped" | "warning" | "done";

/**
 * One turn. A host renders `firstBubble`, the entries before `cardIndex`, the card, unfolded
 * entries from `cardIndex` to `answerIndex`, `finalAnswer`, then the unfolded entries from
 * `answerIndex` on.
 */
export interface ActivityTurn {
  /**
   * Its first message's key; a classifier turn's is `classifier:<turnId>`, before and after its
   * record lands.
   */
  readonly key: string;
  /**
   * The turn runs: the running classifier turn, or while Pi runs the last turn unless it already
   * ended (and, while a classifier hands off, the Pi turn it handed to).
   */
  readonly live: boolean;
  /** The user message that started it; null when a turn starts with another message. */
  readonly firstBubble: HelmUserMessage | null;
  /** Everything after the first bubble except the final answer, in order. */
  readonly entries: readonly ActivityEntry[];
  /**
   * Where the final answer sits in `entries`: entries before this index render above it, the rest
   * (a stop note, a later summary) below it. `entries.length` when there is no final answer.
   */
  readonly answerIndex: number;
  /**
   * Where the card sits in `entries`, at most `answerIndex`: at the turn's first step (a tool call,
   * a plan update or a stop note), so text that came before it stays where it was read; thinking
   * that came before it is moved to the start of the card's steps. 0 for a card a carried plan or a
   * thought's headings make. Entries before it never fold. `answerIndex` when the turn has no card.
   */
  readonly cardIndex: number;
  /** Its tool rows in order, the same objects `entries` holds; nested rows are in `nested`. */
  readonly rows: readonly ActivityRow[];
  /** The text after the turn's last tool call, or null. */
  readonly finalAnswer: {
    readonly key: string;
    readonly messageKey: string;
    readonly part: HelmTextPart;
  } | null;
  /**
   * The step summary: the card's title, or the line under a plan's header (`turnCardText`); null
   * when there is none.
   */
  readonly title: string | null;
  readonly icon: ActivityIcon;
  /**
   * The step its title names first (`summaryTitle`'s lead, or the thought whose headings title
   * it); null when none does. A done card shows its icon in place of the check.
   */
  readonly lead: TurnLead | null;
  /**
   * Epoch ms of its first message, for elapsed time; a classifier turn's is its record's
   * `startedAt`, and null before its record lands. Once finished with an end, no earlier than the
   * end of the turn before it in the same run (`turnTimes`).
   */
  readonly startedAt: number | null;
  /**
   * Epoch ms the finished turn ended (`turnTimes`): a classifier turn's record message
   * `timestamp`, an agent turn's last reply's end from its run's `karst-turn-end` record. Null
   * while live or waiting on a question, and whenever `turnTimes` knows none.
   */
  readonly endedAt: number | null;
  /**
   * While live: the running row's label, else "Compacting…" while Pi compacts the context,
   * "Retrying…" while a failed reply waits for its retry, else what the model does: "Writing…"
   * while reply text streams, "Starting…" until the model service accepted a Pi turn's first
   * request, else "Thinking…". Null when not live.
   */
  readonly liveStep: string | null;
  /** What `liveStep` names, for its icon; null when not live. */
  readonly liveLead: LiveLead | null;
  /**
   * The plan the turn's last decoded `update_plan` call set, or the open tasks the previous turn's
   * plan left when this turn set none (`carried`); null otherwise. Plan calls are not in `rows` or
   * `entries` unless they failed or their result fails the decode. It never sets `title` or `icon`.
   */
  readonly plan: TurnPlan | null;
  /** It has more than its bubbles: a row, text, thinking or another entry (`BD:1050-1067`). */
  readonly hasContent: boolean;
  /**
   * The finished turn's only step is a thought of headings alone, and they are its title: the card
   * shows everything the step would, so it offers no Steps.
   */
  readonly stepsInTitle: boolean;
  /** Some row of the turn, nested rows included, carries an edit whose status is `saved`. */
  readonly saved: boolean;
  /**
   * The accepted revision the turn's last saved project write made, nested rows included; null
   * when it saved none.
   */
  readonly savedRevision: string | null;
  /**
   * While live, something on screen already moves: a running row, text or thinking still
   * streaming with words in it, or redacted thinking still streaming (`BD:1083-1099`). False when
   * not live.
   */
  readonly visiblyInProgress: boolean;
}

/**
 * What a live turn's step is, for its words (`liveStep`) and its icon: the running tool, else Pi's
 * own work or the model's.
 */
export type LiveLead =
  | { readonly kind: "tool"; readonly toolName: string }
  | { readonly kind: "compacting" | "retrying" | "writing" | "thinking" | "starting" };

/** The live step's words when no tool runs. */
const LIVE_WORDS: Readonly<Record<Exclude<LiveLead["kind"], "tool">, string>> = {
  compacting: `Compacting${ellipsis}`,
  retrying: `Retrying${ellipsis}`,
  writing: `Writing${ellipsis}`,
  thinking: `Thinking${ellipsis}`,
  starting: `Starting${ellipsis}`,
};

/** The step a finished card's title names first: its icon stands for the card's done state. */
export type TurnLead =
  | { readonly kind: "tool"; readonly toolName: string }
  | { readonly kind: "thought" };

/** What a turn's card says: its header and the line under it. */
export interface TurnCardText {
  readonly title: string;
  /** The step summary under a plan's header; null without a plan or without a summary. */
  readonly subline: string | null;
}

/** Pi's provider input (`system`) shows nowhere; a finished turn holding only that renders
 * nothing, in the transcript or as the dock's last turn. A live turn shows its live line. */
export function shownTurn(turn: ActivityTurn): boolean {
  return (
    turn.live ||
    turn.firstBubble !== null ||
    turnCardText(turn) !== null ||
    turn.finalAnswer !== null ||
    turn.entries.some(
      (entry) =>
        !(
          entry.kind === "message" &&
          entry.message.role === "other" &&
          entry.message.rawRole === "system"
        ),
    )
  );
}

/**
 * A turn's card text, or null when the turn has no card. Without a plan the step summary is the
 * title. With one the plan heads the card (`planHeading`) and the step summary moves under it. The
 * card's icon is the turn's either way (`ActivityTurn.icon`), never the plan's: a ticked task is
 * the agent's claim, and must not hide a refused save.
 */
export function turnCardText(turn: Pick<ActivityTurn, "title" | "plan">): TurnCardText | null {
  if (turn.plan !== null) return { title: planHeading(turn.plan), subline: turn.title };
  return turn.title === null ? null : { title: turn.title, subline: null };
}

/**
 * Every step of a turn, for the Steps panel: its entries with the final answer as a text step at
 * `answerIndex`, keyed as the text entry it becomes if a tool call follows it.
 */
export function panelEntries(
  turn: Pick<ActivityTurn, "entries" | "answerIndex" | "finalAnswer">,
): readonly ActivityEntry[] {
  const answer = turn.finalAnswer;
  if (answer === null) return turn.entries;
  return [
    ...turn.entries.slice(0, turn.answerIndex),
    {
      kind: "text",
      key: answer.key,
      fold: false,
      messageKey: answer.messageKey,
      part: answer.part,
    },
    ...turn.entries.slice(turn.answerIndex),
  ];
}

export interface TurnActivityInput {
  readonly messages: readonly HelmMessage[];
  readonly openQuestions: readonly HelmQuestion[];
  readonly classifierWaiting: HelmClassifierWaitingV1 | null;
  /** The running classifier turn: its own live turn. */
  readonly classifierTurn: HelmClassifierTurnV1 | null;
  /** `connection === "running"`. */
  readonly running: boolean;
  /** Pi compacts the context inside the run (`compactionRunning`). Absent: it does not. */
  readonly compacting?: boolean;
  /** How held dependency changes ended; a held row reads as its ending. Absent: none known. */
  readonly dependencyEndings?: DependencyEndings;
}

interface TurnDraft {
  readonly key: string;
  readonly startedAt: number | null;
  readonly firstBubble: HelmUserMessage | null;
  readonly messages: HelmMessage[];
  /** Ended by its classifier record. */
  closed: boolean;
  /** The turn id of the classifier record that started it. */
  readonly recordTurnId: string | null;
  /**
   * It begins where a turn begins: a user message, a continuation or a classifier record. Not so
   * for one that begins at a compaction summary (a reload after Pi cut a turn) or at whatever
   * follows a classifier record.
   */
  readonly starter: boolean;
  lastAssistant: HelmAssistantMessage | null;
}

/**
 * A user message continues the turn in two cases, since Pi emits a steer as an ordinary user
 * message: the turn began with a user message and no assistant answered, or the last assistant
 * stopped `toolUse` and every call in it has a final result that was not interrupted.
 */
function continues(turn: TurnDraft): boolean {
  if (turn.closed) return false;
  const last = turn.lastAssistant;
  if (last === null) return turn.firstBubble !== null;
  return (
    last.stopReason === "toolUse" &&
    last.parts.every((part) => part.kind !== "tool" || hasFinalResult(part))
  );
}

function draftOf(
  message: HelmMessage,
  recordTurnId: string | null = null,
  key: string = message.key,
): TurnDraft {
  return {
    key,
    startedAt: message.timestamp ?? null,
    firstBubble: message.role === "user" ? message : null,
    messages: message.role === "user" ? [] : [message],
    closed: false,
    recordTurnId,
    starter:
      recordTurnId !== null ||
      message.role === "user" ||
      continuationDetails(message) !== undefined,
    lastAssistant: message.role === "assistant" ? message : null,
  };
}

/** When a reply ended, from the record of the run it belongs to (`HelmTurnEndDetailsV2`). */
interface ReplyEnd {
  readonly endedAt: number;
  /** The run's record: replies of one run share it. */
  readonly run: HelmTurnEndDetailsV2;
}

/**
 * Each recorded reply's end, by the reply. A reply is looked up only in the first record after it,
 * its own run's, since two runs can stamp replies alike; within that record, replies stamped alike
 * take its ends named so in order.
 */
type ReplyEnds = ReadonlyMap<HelmAssistantMessage, ReplyEnd>;

function segment(messages: readonly HelmMessage[]): {
  readonly turns: TurnDraft[];
  readonly replies: ReplyEnds;
} {
  const turns: TurnDraft[] = [];
  const replies = new Map<HelmAssistantMessage, ReplyEnd>();
  // Replies since the last record, which their run's record names.
  let unrecorded: HelmAssistantMessage[] = [];
  const recordKeys = new Set<string>();
  let current: TurnDraft | null = null;
  for (const message of messages) {
    const recorded = classifierRecord(message);
    if (recorded !== undefined) {
      // A classifier record starts its turn and, with its outcome, ends it. The turn keeps the key
      // it had while it ran (`classifier:<turnId>`), so a view of it survives the record landing;
      // a turn id seen twice falls back to the message key, as keys must be unique.
      const key = `classifier:${recorded.turnId}`;
      const unique = !recordKeys.has(key);
      recordKeys.add(key);
      // The record lands as the turn ends, so the record's own `startedAt` starts the turn.
      current = {
        ...draftOf(message, recorded.turnId, unique ? key : message.key),
        startedAt: recorded.startedAt,
      };
      current.closed = true;
      turns.push(current);
      continue;
    }
    // A run's record belongs to no turn: it only says when the run's replies ended.
    if (isTurnEnd(message)) {
      const run = turnEndDetails(message);
      if (run !== undefined) {
        // In order: the k-th reply stamped t takes the k-th end named t.
        const ends = run.ends.slice();
        for (const reply of unrecorded) {
          const at = ends.findIndex((end) => end.reply === reply.timestamp);
          if (at >= 0) replies.set(reply, { endedAt: ends.splice(at, 1)[0]!.endedAt, run });
        }
      }
      unrecorded = [];
      continue;
    }
    // A retry's record stays in its turn, where it marks the failed reply as re-run.
    if ((isKarstKeyRetry(message) || isPersonRetry(message)) && current !== null) {
      current.messages.push(message);
      continue;
    }
    if (message.role === "assistant" && message.stopReason !== "toolUse") unrecorded.push(message);
    if (message.role === "user") {
      if (current !== null && continues(current)) current.messages.push(message);
      else turns.push((current = draftOf(message)));
      continue;
    }
    // An automatic continuation starts its own turn: Karst, not the person, began it, so its rows
    // and proofs are its own and its save does not resolve the person's turn's refusals.
    if (current === null || current.closed || continuationDetails(message) !== undefined) {
      turns.push((current = draftOf(message)));
      continue;
    }
    current.messages.push(message);
    if (message.role === "assistant") current.lastAssistant = message;
  }
  return { turns, replies };
}

/**
 * The person stopped the message. Pi reports `aborted` when its abort signal fired; a message
 * closed by Pi exiting also reads `aborted`, and that is a failure to show.
 */
function stoppedByPerson(message: Pick<HelmAssistantMessage, "stopReason" | "errorMessage">) {
  return message.stopReason === "aborted" && message.errorMessage !== PI_EXITED_MID_MESSAGE;
}

/** A provider error's facts on its line: the sentence's kind, the provider's id and Pi's text. */
interface ProviderErrorFacts {
  readonly error: ProviderErrorKind;
  readonly provider: string;
  readonly detail: string | null;
}

/**
 * An assistant message's stop line. Flat, so an unchanged line keeps its object (`sameFields`).
 *
 * - `stopped`: the person's Stop, also of a retry's wait.
 * - `ended`: another stop reason (`length`, Pi exiting mid-message), `text` as Pi gave it.
 * - `retrying`: a provider error Pi will retry, while the turn runs; the attempt, its limit and
 *   the wait are null until Pi schedules the retry (`willRetry` only).
 * - `recovered`: the retry's attempt worked; the attempt and its limit are null for a re-run on
 *   the next Karst key, and for a person's Retry (`person`), whatever its re-run did.
 * - `failed`: the error ended the turn, after `attempts` attempts.
 */
export type StopNote =
  | { readonly kind: "stopped" }
  /** A stopped reply a person's Continue re-runs: `running` until the re-run's reply settles. */
  | { readonly kind: "continued"; readonly running: boolean }
  | { readonly kind: "ended"; readonly text: string }
  | (ProviderErrorFacts & {
      readonly kind: "retrying";
      readonly attempt: number | null;
      readonly maxAttempts: number | null;
      readonly delayMs: number | null;
    })
  | (ProviderErrorFacts & {
      readonly kind: "recovered";
      readonly attempt: number | null;
      readonly maxAttempts: number | null;
      readonly person?: true;
    })
  | (ProviderErrorFacts & { readonly kind: "failed"; readonly attempts: number });

/** A stop line that tells how the turn ended, with its message. */
interface TurnStop {
  readonly message: HelmAssistantMessage;
  readonly note: StopNote;
}

/** A retry Pi scheduled that no Stop cancelled: the next assistant message is its attempt. */
function retried(message: HelmAssistantMessage | undefined): boolean {
  return (
    message?.stopReason === "error" &&
    message.retry !== undefined &&
    message.retry.outcome === undefined
  );
}

/**
 * The stop lines of `messages` (a turn, or a compact transcript), by message key; a message with
 * none is absent. Pi's retries chain failed messages within one run: the assistant message after
 * one with a `retry` no Stop cancelled is that retry's attempt, and a user message ends the chain.
 * A chain shows one line, on the message where it settled: the failed message whose retry's attempt
 * worked or still runs, or the last attempt's own line. `live`: the last run goes on, so a retry
 * whose attempt has not started is still waiting. A failed reply followed by a Karst key retry's
 * record (`isKarstKeyRetry`) chains the same way: the next reply is its re-run, on the next key or
 * under a lower output cap. So does a failed or stopped reply followed by a person's Retry record
 * (`isPersonRetry`, Retry or Continue), except that its re-run counts its attempts afresh and the
 * reply keeps a muted "Retried." or "Continued." line whatever the re-run did; with no reply after
 * the record, the reply keeps its own line.
 */
export function stopNotes(
  messages: readonly HelmMessage[],
  live: boolean,
): ReadonlyMap<string, StopNote> {
  const runs: HelmAssistantMessage[][] = [[]];
  const keyRetried = new Set<HelmAssistantMessage>();
  const personRetried = new Set<HelmAssistantMessage>();
  for (const message of messages)
    if (message.role === "user") runs.push([]);
    else if (message.role === "assistant") runs.at(-1)!.push(message);
    else if (isKarstKeyRetry(message) || isPersonRetry(message)) {
      const failed = runs.at(-1)!.at(-1);
      if (failed?.stopReason === "error")
        (isPersonRetry(message) ? personRetried : keyRetried).add(failed);
      else if (failed?.stopReason === "aborted" && isPersonRetry(message))
        personRetried.add(failed);
    }
  const notes = new Map<string, StopNote>();
  for (const [run, replies] of runs.entries()) {
    const going = live && run === runs.length - 1;
    let attempts = 0;
    for (const [index, message] of replies.entries()) {
      const before = replies[index - 1];
      attempts =
        retried(before) || (before !== undefined && keyRetried.has(before)) ? attempts + 1 : 1;
      const next = replies[index + 1]?.stopReason;
      // A `karst` reply refused for its key's balance (an exhausted key, or an output cap the key
      // cannot afford), last in a turn that goes on: the service re-runs it before the record lands.
      const switching =
        going &&
        next === undefined &&
        message.provider === KARST_PROVIDER_ID &&
        message.stopReason === "error" &&
        (karstKeyExhausted(message.errorMessage ?? "") ||
          karstOutputCapRetry(message.errorMessage ?? "") !== undefined);
      const note =
        personRetried.has(message) && (next !== undefined || going)
          ? personRetryNote(message, next)
          : keyRetried.has(message) || switching
            ? keyRetryNote(message, next, going, attempts)
            : stopNoteOf(message, next, going, attempts);
      if (note !== null) notes.set(message.key, note);
    }
  }
  return notes;
}

/** A failed reply re-run on the next Karst key: as a retry of Pi's, with no attempt count. */
function keyRetryNote(
  message: HelmAssistantMessage,
  next: HelmAssistantMessage["stopReason"] | undefined,
  going: boolean,
  attempts: number,
): StopNote | null {
  const facts: ProviderErrorFacts = {
    error: providerErrorKind(message.errorMessage),
    provider: message.provider,
    detail: message.errorMessage ?? null,
  };
  if (next === "pending" || (next === undefined && going))
    return { ...facts, kind: "retrying", attempt: null, maxAttempts: null, delayMs: null };
  if (next === "stop" || next === "toolUse")
    return { ...facts, kind: "recovered", attempt: null, maxAttempts: null };
  return next === undefined ? { ...facts, kind: "failed", attempts } : null;
}

/**
 * A failed reply a person's Retry re-runs, or a stopped one their Continue does, once the re-run
 * started or runs: waiting, else done.
 */
function personRetryNote(
  message: HelmAssistantMessage,
  next: HelmAssistantMessage["stopReason"] | undefined,
): StopNote {
  // A Stop, also during Pi's retry wait, reads Stopped: its re-run is a Continue.
  if (
    message.stopReason !== "error" ||
    message.retry?.outcome === "cancelled" ||
    message.willRetry === "cancelled"
  )
    return { kind: "continued", running: next === undefined || next === "pending" };
  const facts: ProviderErrorFacts = {
    error: providerErrorKind(message.errorMessage),
    provider: message.provider,
    detail: message.errorMessage ?? null,
  };
  return next === undefined || next === "pending"
    ? { ...facts, kind: "retrying", attempt: null, maxAttempts: null, delayMs: null }
    : { ...facts, kind: "recovered", attempt: null, maxAttempts: null, person: true };
}

/** One message's line; `next` is the stop reason of the run's next assistant message. */
function stopNoteOf(
  message: HelmAssistantMessage,
  next: HelmAssistantMessage["stopReason"] | undefined,
  going: boolean,
  attempts: number,
): StopNote | null {
  const { stopReason, retry } = message;
  if (stopReason === "pending" || stopReason === "stop" || stopReason === "toolUse") return null;
  if (stopReason !== "error") {
    if (stoppedByPerson(message)) return { kind: "stopped" };
    return {
      kind: "ended",
      text:
        message.errorMessage === undefined
          ? `stopped: ${stopReason}`
          : `stopped: ${stopReason} — ${message.errorMessage}`,
    };
  }
  const facts: ProviderErrorFacts = {
    error: providerErrorKind(message.errorMessage),
    provider: message.provider,
    detail: message.errorMessage ?? null,
  };
  if (retry?.outcome === "cancelled" || message.willRetry === "cancelled")
    return { kind: "stopped" };
  if (retry === undefined)
    return message.willRetry === true && next === undefined && going
      ? { ...facts, kind: "retrying", attempt: null, maxAttempts: null, delayMs: null }
      : { ...facts, kind: "failed", attempts };
  if (next === "pending" || (next === undefined && going))
    return {
      ...facts,
      kind: "retrying",
      attempt: retry.attempt,
      maxAttempts: retry.maxAttempts,
      delayMs: retry.delayMs,
    };
  if (next === "stop" || next === "toolUse")
    return { ...facts, kind: "recovered", attempt: retry.attempt, maxAttempts: retry.maxAttempts };
  // The run ended before the retry's attempt: a failure. Else the attempt carries the line.
  return next === undefined ? { ...facts, kind: "failed", attempts } : null;
}

/** The mark before a provider error's line: a retry's, or a failure's (text presentation). */
export const RETRY_MARK = "↻";
export const FAILURE_MARK = "\u26a0\ufe0e";

/**
 * A stop line as the transcript and the activity panel word it: `mark` is decoration, shown
 * before `text` and hidden from assistive technology.
 */
export function stopNoteText(
  note: StopNote,
  providerLabel: string | null,
): { readonly mark: string | null; readonly text: string } {
  if (note.kind === "stopped") return { mark: null, text: "Stopped" };
  if (note.kind === "continued")
    return { mark: null, text: note.running ? "Stopped. Continuing…" : "Stopped. Continued." };
  if (note.kind === "ended") return { mark: null, text: note.text };
  // A Karst key has no sign-in: the person replaces it among the Karst keys.
  const { head, tail } =
    note.error === "login" && note.provider === KARST_PROVIDER_ID
      ? { head: "Karst refused the key", tail: " Check the Karst keys in Settings." }
      : providerErrorSentence(note.error, providerLabel);
  const sentence = `${head}.${tail}`;
  switch (note.kind) {
    case "retrying": {
      if (note.attempt === null || note.maxAttempts === null || note.delayMs === null)
        return { mark: RETRY_MARK, text: `${sentence} Retrying…` };
      const seconds = Math.max(1, Math.ceil(note.delayMs / 1000));
      return {
        mark: RETRY_MARK,
        text: `${sentence} Retrying in ${String(seconds)} s (attempt ${String(note.attempt)} of ${String(note.maxAttempts)})…`,
      };
    }
    case "recovered":
      return {
        mark: RETRY_MARK,
        text:
          note.person === true
            ? `${sentence} Retried.`
            : note.attempt === null || note.maxAttempts === null
              ? karstOutputCapRetry(note.detail ?? "") === undefined
                ? `${sentence} Retried with the next Karst key.`
                : `${sentence} Retried with a lower output limit.`
              : `${sentence} Retried, attempt ${String(note.attempt)} of ${String(note.maxAttempts)} worked.`,
      };
    case "failed":
      // The account hint stays last, where the person acts on it.
      return {
        mark: FAILURE_MARK,
        text:
          note.attempts > 1
            ? `${head}. Gave up after ${String(note.attempts)} attempts.${tail}`
            : sentence,
      };
  }
}

interface RowDraft {
  readonly part: HelmToolPart | HelmNestedToolCall;
  readonly facts: RowFacts | null;
  readonly nested: readonly RowDraft[];
  resolution: RowResolution | null;
}

function rowDraft(part: HelmToolPart | HelmNestedToolCall, endings: DependencyEndings): RowDraft {
  return {
    part,
    facts: rowFacts(part, endings),
    nested: (part.nestedCalls ?? []).map((nested) => rowDraft(nested, endings)),
    resolution: null,
  };
}

/** Nested calls first: a call's own result arrives after its nested calls'. */
function postOrder(rows: readonly RowDraft[], into: RowDraft[] = []): RowDraft[] {
  for (const row of rows) {
    postOrder(row.nested, into);
    into.push(row);
  }
  return into;
}

/**
 * The correction pass (`BD:222-275`), within one turn: walking back, each target and each call
 * `target` argument remember their nearest later save or discard, each target every path saved
 * later and whether a later save was served or repaired (`renderedOf`). A drafted-with-diagnostics
 * row or a refused `accept_draft` or `application_write` resolves on a later save on its target
 * with no discard between; a refused edit with paths resolves once all its paths are saved later; a
 * writer's request refused before it reached a target resolves on a later save, by any tool,
 * whose call has an equal `target` argument as written (absent equals absent), with no such
 * discard between. A save not served resolves on any later served save on its target, one that
 * failed on any later one that repairs. While the turn runs, a row that could still resolve is
 * recovering.
 */
function markResolutions(rows: readonly RowDraft[], live: boolean): void {
  const next = new Map<string, "saved" | "discarded">();
  const nextByArgument = new Map<string, "saved" | "discarded">();
  const saved = new Map<string, Set<string>>();
  // The targets a later save was served on, and those one repaired on.
  const served = new Set<string>();
  const repaired = new Set<string>();
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    const edit = row.facts?.edit;
    if (edit === undefined) continue;
    // The call's `target` argument as written; an absent one is "".
    const argument = JSON.stringify(record(row.part.args)?.target) ?? "";
    const later = edit.target === null ? nextByArgument.get(argument) : next.get(edit.target);
    if (edit.resolve === "target" || edit.resolve === "request" || edit.resolve === "drafted") {
      if (later === "saved") row.resolution = "resolved";
      else if (edit.resolve !== "drafted" && live && later === undefined)
        row.resolution = "recovering";
    } else if (edit.resolve === "paths") {
      const proven = edit.target === null ? undefined : saved.get(edit.target);
      if (edit.paths.every((path) => proven?.has(path) === true)) row.resolution = "resolved";
      else if (live) row.resolution = "recovering";
    } else if (edit.resolve === "held" || edit.resolve === "page" || edit.resolve === "server") {
      const proven = edit.resolve === "held" ? served : repaired;
      if (edit.target !== null && proven.has(edit.target)) row.resolution = "resolved";
      else if (live) row.resolution = "recovering";
    }
    if (edit.target === null) continue;
    if (edit.status === "saved") {
      next.set(edit.target, "saved");
      nextByArgument.set(argument, "saved");
      const set = saved.get(edit.target) ?? new Set<string>();
      for (const path of edit.paths) set.add(path);
      saved.set(edit.target, set);
      if (edit.proves !== undefined) served.add(edit.target);
      if (edit.proves === "repaired") repaired.add(edit.target);
    } else if (edit.status === "discarded") {
      next.set(edit.target, "discarded");
      nextByArgument.set(argument, "discarded");
    }
  }
}

interface RowSummary {
  readonly row: ActivityRow;
  readonly facts: RowFacts | null;
  /** Holds open by itself, not through a nested call. */
  readonly own: boolean;
  readonly resolution: RowResolution | null;
}

function finishRow(
  draft: RowDraft,
  live: boolean,
  questions: ReadonlyMap<string, HelmQuestion>,
  into: RowSummary[],
): ActivityRow {
  const index = into.length;
  into.push(undefined as never);
  const nested = draft.nested.map((child) => finishRow(child, live, questions, into));
  const { row, own } = rowOf(draft, nested, live, questions);
  into[index] = { row, facts: draft.facts, own, resolution: draft.resolution };
  return row;
}

/** A row from its draft and its nested rows; `own`: it holds open by itself. */
function rowOf(
  draft: RowDraft,
  nested: readonly ActivityRow[],
  live: boolean,
  questions: ReadonlyMap<string, HelmQuestion>,
): { readonly row: ActivityRow; readonly own: boolean } {
  const { part, facts, resolution } = draft;
  const question =
    questions.has(part.toolCallId) ||
    facts?.asks === true ||
    nested.some((child) => child.question);
  const own =
    questions.has(part.toolCallId) ||
    (facts === null ? !live || isStopped(part) : facts.hold && resolution === null);
  // A call holding rows open reads as the change it asks about, not as running work.
  const asked = questions.get(part.toolCallId);
  const plan = asked?.kind === "row-hold" ? asked.hold.preview?.plan : undefined;
  const view = composeView(part, facts, live, resolution);
  const row: ActivityRow = {
    toolCallId: part.toolCallId,
    part,
    view:
      plan !== undefined && isDatabaseCleanupRowPlanV1(plan) && view.state === "running"
        ? { ...view, label: rowHoldTitle(plan.scope, plan.rows.length, plan.collection) }
        : view,
    open: own || nested.some((child) => child.open),
    stream: rowStream(part, facts, live),
    question,
    input:
      question ||
      (facts?.confirm === true && resolution === null) ||
      nested.some((child) => child.input),
    nested,
  };
  return { row, own };
}

/**
 * True when `a` and `b` have the same own keys and each value is the same: `===`, or two arrays of
 * the same length whose items are `===`. Generic, so a field added to a row or its view takes part.
 */
function sameFields(a: object, b: object): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(right);
  return (
    keys.length === Object.keys(left).length &&
    keys.every((key) => {
      const x = left[key];
      const y = right[key];
      return (
        x === y ||
        (Array.isArray(x) &&
          Array.isArray(y) &&
          x.length === y.length &&
          x.every((item, index) => item === y[index]))
      );
    })
  );
}

/**
 * `prior` when the rebuilt `next` equals it (`sameFields`, its view and nested rows reused the same
 * way first), so an unchanged row keeps its object across a re-created turn; else a new row.
 */
function keptRow(next: ActivityRow, prior: ActivityRow | undefined): ActivityRow {
  if (prior === undefined) return next;
  let nested = next.nested;
  if (nested.length > 0 && prior.nested.length > 0) {
    const priorNested = new Map(prior.nested.map((row) => [row.toolCallId, row]));
    nested = nested.map((row) => keptRow(row, priorNested.get(row.toolCallId)));
  }
  const view = sameFields(prior.view, next.view) ? prior.view : next.view;
  const row =
    view === next.view && nested.every((child, index) => child === next.nested[index])
      ? next
      : { ...next, view, nested };
  return sameFields(prior, row) ? prior : row;
}

/** Serialized sizes of complete arguments, by their frozen value: each is measured once. */
const argumentsSizes = new WeakMap<object, number>();

/** How large a call's complete arguments are, in serialized characters (0 without any). */
function argumentsSize(args: unknown): number {
  if (typeof args !== "object" || args === null) return 0;
  let size = argumentsSizes.get(args);
  if (size === undefined) argumentsSizes.set(args, (size = JSON.stringify(args).length));
  return size;
}

/** Tools whose call changes the running app or its data, outside a save: they name a card. */
const CHANGING_TOOLS: ReadonlySet<string> = new Set([
  "app_act",
  "data_create",
  "data_update",
  "data_remove",
  "cleanup_database",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
]);

/**
 * The card's title from final rows (plan section 4, Summary): open rows' sentences, then the
 * revision title of the save with the largest arguments and the count of the other saves, when
 * that save gave one, else what one `application_write` did
 * ("changed the application" for several that differ) and saved paths, then the last step that
 * changed the app or its data (`CHANGING_TOOLS`), or, when nothing else names the turn, its last
 * step, then the read count and the count of the rest. Stop notes count as open rows; resolved
 * and recovering rows are not counted, except that a save among them counts among the saved paths.
 * `lead`: the tool of the step the title names first among the saves, that step and the reads.
 */
function summaryTitle(
  rows: readonly RowSummary[],
  stops: readonly TurnStop[],
): { readonly title: string | null; readonly lead: string | null } {
  const budget = { left: NAMED_PATHS };
  // The tools of the first save (not an attachment's), attachment save and read: the lead's.
  let saveTool: string | undefined;
  let attachmentTool: string | undefined;
  let readTool: string | undefined;
  const segments: { readonly text: string; readonly ours: boolean }[] = [];
  const saved: string[] = [];
  const attachments: string[] = [];
  let savedSource = false;
  const changed: string[] = [];
  // The saves of the agent's own changes (not a person's file): revision titles and sizes.
  const saves: { readonly title: string | undefined; readonly size: number }[] = [];
  const reads: string[] = [];
  const others: RowSummary[] = [];
  for (const entry of rows) {
    const edit = entry.facts?.edit;
    // A resolved or recovering row is told by the save that proves it, or is still being
    // repaired; a save among them still counts as saved.
    if (
      entry.row.view.state === "running" ||
      (entry.resolution !== null && edit?.status !== "saved")
    )
      continue;
    if (entry.own) {
      const paths =
        edit !== undefined && !edit.named && edit.paths.length > 0
          ? ` (${pathWords(edit.paths, budget)})`
          : "";
      segments.push({ text: `${entry.row.view.label}${paths}`, ours: false });
    } else if (edit?.status === "saved") {
      if (edit.attachment === true) attachmentTool ??= entry.row.part.toolName;
      else saveTool ??= entry.row.part.toolName;
      if (edit.attachment !== true)
        saves.push({ title: edit.title, size: argumentsSize(entry.row.part.args) });
      if (edit.changes !== undefined) changed.push(edit.changes);
      else if (edit.paths.length === 0) savedSource = true;
      (edit.attachment === true ? attachments : saved).push(...edit.paths);
    } else if (entry.facts?.reads !== undefined && entry.facts.reads.length > 0) {
      readTool ??= entry.row.part.toolName;
      reads.push(...entry.facts.reads);
    } else others.push(entry);
  }
  for (const { message, note } of stops)
    segments.push({
      text:
        note.kind === "stopped"
          ? "Stopped"
          : note.kind === "failed"
            ? "Failed"
            : `Stopped: ${message.stopReason}`,
      ours: false,
    });
  const changes = unique(changed);
  const savedPaths = unique(saved);
  // The save with the largest arguments names the turn; a setup or a follow-up fix is counted.
  let largest = saves[0];
  for (const save of saves) if (save.size > largest!.size) largest = save;
  const titled = largest?.title;
  if (titled !== undefined) {
    segments.push({ text: titled, ours: false });
    if (saves.length > 1)
      segments.push({ text: plural(saves.length - 1, "other save"), ours: true });
  } else {
    if (changes.length > 0)
      segments.push({ text: changes.length === 1 ? changes[0]! : CHANGED_APPLICATION, ours: true });
    if (savedPaths.length > 0)
      segments.push({ text: `saved ${plural(savedPaths.length, "file")}`, ours: true });
    else if (savedSource) segments.push({ text: "saved source", ours: true });
  }
  const savedAttachments = unique(attachments);
  if (savedAttachments.length > 0)
    segments.push({ text: `saved ${pathWords(savedAttachments, budget)}`, ours: true });
  const readPaths = unique(reads);
  // A step stands for the rest when it changed something, or when nothing else would name the turn.
  let named: RowSummary | undefined;
  for (const entry of others) if (CHANGING_TOOLS.has(entry.row.part.toolName)) named = entry;
  if (named === undefined && segments.length === 0 && readPaths.length === 0) named = others.at(-1);
  // An app step is named by its intent alone: its route is the row's to show.
  if (named !== undefined)
    segments.push({ text: named.row.view.intent ?? named.row.view.label, ours: false });
  if (readPaths.length > 0)
    segments.push({ text: `read ${plural(readPaths.length, "file")}`, ours: true });
  const rest = others.length - (named === undefined ? 0 : 1);
  if (rest > 0)
    segments.push({
      text: segments.length === 0 ? plural(rest, "step") : plural(rest, "other step"),
      ours: true,
    });
  const lead = saveTool ?? attachmentTool ?? named?.row.part.toolName ?? readTool ?? null;
  if (segments.length === 0) return { title: null, lead };
  const title = segments
    .map((item, index) =>
      index === 0 ? (item.ours ? upperFirst(item.text) : item.text) : lowerFirst(item.text),
    )
    .join(", ");
  return { title, lead };
}

/**
 * How long a run may take from its prompt's `timestamp` to its `agent_start`: Pi stamps the prompt
 * after any compaction it runs first and its `before_agent_start` handlers, then starts the run.
 * A turn that began earlier than that began in an earlier run (Pi exited before replying, and the
 * next message continued the turn), so the run's end would not end it.
 */
export const RUN_START_SLACK_MS = 2_000;

/** A turn's bounds for its finished duration; `endedAt` null when they are not known. */
interface TurnTimes {
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

/**
 * When a turn started and ended, from the transcript so a reload keeps it. A classifier turn runs
 * from its record's `startedAt` to the record message. An agent turn ends when its last assistant
 * message, a reply that did not stop `toolUse`, ended, as its run's record says. Pi stamps a queued
 * follow-up or steer when it was queued, so a turn that a reply of the same run ended before it
 * starts no earlier than that end. No end for a turn that does not begin as a turn begins, whose
 * last reply no record names, that began before its run, or that would end before it starts.
 */
function turnTimes(draft: TurnDraft, before: TurnDraft | null, replies: ReplyEnds): TurnTimes {
  const start = draft.startedAt;
  const none = { startedAt: start, endedAt: null };
  if (start === null || !draft.starter) return none;
  if (draft.recordTurnId !== null) {
    const end = draft.messages[0]?.timestamp;
    return end !== undefined && end >= start ? { startedAt: start, endedAt: end } : none;
  }
  const last = draft.lastAssistant;
  const end = last === null ? undefined : replies.get(last);
  if (end === undefined || start < end.run.runStartedAt - RUN_START_SLACK_MS) return none;
  const prior = before?.lastAssistant;
  const priorEnd = prior == null ? undefined : replies.get(prior);
  const startedAt = priorEnd?.run === end.run ? Math.max(start, priorEnd.endedAt) : start;
  return end.endedAt >= startedAt ? { startedAt, endedAt: end.endedAt } : none;
}

function finishTurn(
  draft: TurnDraft,
  times: TurnTimes,
  live: boolean,
  questions: ReadonlyMap<string, HelmQuestion>,
  openRecord: HelmClassifierRecordV1 | undefined,
  own: ReturnType<typeof lastPlanCallOf>,
  previous: ReturnType<typeof lastPlanCallOf>,
  prior: ActivityTurn | undefined,
  compacting: boolean,
  endings: DependencyEndings,
): ActivityTurn {
  // The final answer: the last non-blank text, when it follows the turn's last tool call
  // (`BD:355-371`), walking every message of the turn.
  let lastTool = -1;
  let lastText: {
    readonly at: number;
    readonly messageKey: string;
    readonly part: HelmTextPart;
  } | null = null;
  let at = 0;
  for (const message of draft.messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      // A plan call is not a row, so text before a closing plan update is still the answer.
      if (part.kind === "tool") {
        if (!isPlanCall(part)) lastTool = at;
      } else if (part.kind === "text" && part.text.trim() !== "")
        lastText = { at, messageKey: message.key, part };
      at += 1;
    }
  }
  const final = lastText !== null && lastText.at > lastTool ? lastText : null;

  const rowDrafts: RowDraft[] = [];
  for (const message of draft.messages)
    if (message.role === "assistant")
      for (const part of message.parts)
        if (part.kind === "tool" && !isPlanCall(part)) rowDrafts.push(rowDraft(part, endings));
  markResolutions(postOrder(rowDrafts), live);
  const summaries: RowSummary[] = [];
  const priorRows = new Map(prior?.rows.map((row) => [row.toolCallId, row]));
  const rows = rowDrafts.map((row) =>
    keptRow(finishRow(row, live, questions, summaries), priorRows.get(row.part.toolCallId)),
  );
  const byId = new Map(rows.map((row) => [row.toolCallId, row]));

  const entries: ActivityEntry[] = [];
  let answerIndex = -1;
  const notes = stopNotes(draft.messages, live);
  // The lines that tell how the turn ended: a retry that waits or worked is not one.
  const stops: TurnStop[] = [];
  const priorEntries = new Map(prior?.entries.map((entry) => [entry.key, entry]));
  // The entry index of the turn's first step: where its card goes.
  let firstStep: number | undefined;
  for (const message of draft.messages) {
    switch (message.role) {
      case "user":
        entries.push({ kind: "bubble", key: `message:${message.key}`, fold: false, message });
        break;
      case "assistant": {
        for (const part of message.parts) {
          const key = `part:${part.key}`;
          switch (part.kind) {
            case "tool": {
              firstStep ??= entries.length;
              const row = byId.get(part.toolCallId);
              if (row === undefined) break;
              entries.push({ kind: "row", key: `tool:${part.toolCallId}`, fold: !row.open, row });
              break;
            }
            case "text":
              if (part === final?.part) answerIndex = entries.length;
              if (part === final?.part || part.text.trim() === "") break;
              entries.push({ kind: "text", key, fold: true, messageKey: message.key, part });
              break;
            case "thinking":
              if (!part.redacted && part.text.trim() === "") break;
              entries.push({ kind: "thinking", key, fold: true, messageKey: message.key, part });
              break;
            case "image":
              entries.push({ kind: "image", key, fold: true, messageKey: message.key, part });
              break;
            case "unknown":
              entries.push({ kind: "unknown", key, fold: false, messageKey: message.key, part });
              break;
          }
        }
        const made = notes.get(message.key);
        if (made !== undefined) {
          const key = `stop:${message.key}`;
          const was = priorEntries.get(key);
          const note = was?.kind === "stop" && sameFields(was.note, made) ? was.note : made;
          if (note.kind !== "retrying" && note.kind !== "recovered" && note.kind !== "continued") {
            stops.push({ message, note });
            firstStep ??= entries.length;
          }
          entries.push({ kind: "stop", key, fold: false, message, note });
        }
        break;
      }
      case "custom": {
        // A retry's record shows only as the failed reply's line (`stopNotes`).
        if (isKarstKeyRetry(message) || isPersonRetry(message)) break;
        const recorded = classifierRecord(message);
        entries.push(
          recorded === undefined
            ? { kind: "message", key: `message:${message.key}`, fold: false, message }
            : {
                kind: "classifier",
                key: `message:${message.key}`,
                fold: false,
                message,
                record: recorded,
                open: recorded === openRecord,
              },
        );
        break;
      }
      default:
        entries.push({ kind: "message", key: `message:${message.key}`, fold: false, message });
    }
  }

  let running: RowSummary | undefined;
  for (const entry of summaries) if (entry.row.view.state === "running") running = entry;
  const plan =
    own !== null
      ? turnPlanOf(own.toolCallId, own.plan, live)
      : previous === null
        ? null
        : carriedPlanOf(previous.toolCallId, previous.plan);
  // A continuing bubble is the person's, not a chunk of the turn's work; a plan it set is its work.
  const hasContent =
    entries.some((entry) => entry.kind !== "bubble") || final !== null || own !== null;
  // What still streams: reply text with words in it, and thinking with words or redacted, which
  // shows its shimmering "Thinking" without words: how many parts of each.
  let writers = 0;
  let thinkers = 0;
  if (live)
    for (const message of draft.messages)
      if (message.role === "assistant")
        for (const part of message.parts) {
          writers += writes(part);
          thinkers += thinks(part);
        }
  const writing = writers > 0;
  const thinking = thinkers > 0;
  // With no tool running the step is Pi's own work on the context, a failed reply's wait for its
  // retry (the reply's line says "retrying" until the attempt's reply opens), or the model's:
  // writing its reply, else thinking, which covers a wait for its next words. Pi opens a reply once
  // the model service accepted the request (`message_start`), so a Pi turn with nothing yet and no
  // reply is still starting; a classifier's turn is its model at work. The plan's active task heads
  // the card (`turnCardText`), so the live step does not repeat it.
  const last = draft.lastAssistant;
  const liveLead: LiveLead | null = !live
    ? null
    : running !== undefined
      ? { kind: "tool", toolName: running.row.part.toolName }
      : {
          kind: compacting
            ? "compacting"
            : last !== null && notes.get(last.key)?.kind === "retrying"
              ? "retrying"
              : writing
                ? "writing"
                : hasContent || last !== null || draft.recordTurnId !== null
                  ? "thinking"
                  : "starting",
        };
  const liveStep =
    liveLead === null
      ? null
      : liveLead.kind === "tool"
        ? running!.row.view.label
        : LIVE_WORDS[liveLead.kind];
  const visiblyInProgress = live && (running !== undefined || writing || thinking);
  const anyFinal = summaries.some((entry) => entry.row.view.state !== "running");
  // A finished turn whose only step is a thought with headings: the headings title the card, which
  // has no steps left to show when nothing is under them.
  const only = entries.length === 1 ? entries[0] : undefined;
  const thought =
    !live && rows.length === 0 && only?.kind === "thinking" && !only.part.redacted
      ? thoughtOf(only.part.text, true)
      : null;
  const headed = thought !== null && thought.headings.length > 0;
  const stepsInTitle = headed && thought.body === "";
  // A turn without a step has no card while live: until one comes it may be a plain answer, and a
  // card that went away once the answer ended would move what the person was reading.
  const noStepDone = live && !anyFinal && stops.length === 0;
  const summary =
    noStepDone || (rows.length === 0 && stops.length === 0) ? null : summaryTitle(summaries, stops);
  // Until a step ends, the live step titles a live card.
  const stepTitle = noStepDone && (rows.length > 0 || plan !== null);
  const title = noStepDone
    ? stepTitle
      ? liveStep
      : null
    : summary === null
      ? headed
        ? thought.headings.join(", ")
        : null
      : summary.title;
  const lead: TurnLead | null =
    summary?.lead != null
      ? { kind: "tool", toolName: summary.lead }
      : headed && summary === null && !live
        ? { kind: "thought" }
        : null;
  const answerAt = answerIndex < 0 ? entries.length : answerIndex;
  const card = turnCardText({ title, plan }) !== null;
  let cardIndex = card
    ? Math.min(own === null && plan !== null ? 0 : (firstStep ?? 0), answerAt)
    : answerAt;
  // Only what the agent wrote to the person stays above the card: thinking before its place moves
  // to the start of its steps, and folds with them.
  if (card && cardIndex > 0) {
    const before = entries.splice(0, cardIndex);
    const above = before.filter((entry) => entry.kind !== "thinking");
    entries.unshift(...above, ...before.filter((entry) => entry.kind === "thinking"));
    cardIndex = above.length;
  }
  // Only a card folds entries, and only those after it.
  for (const [index, entry] of entries.entries())
    if (entry.fold && (!card || index < cardIndex)) entries[index] = { ...entry, fold: false };
  const question =
    rows.some((row) => row.question) ||
    entries.some((entry) => entry.kind === "classifier" && entry.open);
  const icon: ActivityIcon = question
    ? "question"
    : live
      ? "live"
      : stops.some(({ note }) => note.kind === "stopped")
        ? "stopped"
        : stops.length > 0 || rows.some((row) => row.open)
          ? "warning"
          : "done";
  for (const [index, entry] of entries.entries()) {
    const was = priorEntries.get(entry.key);
    if (was !== undefined && sameFields(was, entry)) entries[index] = was;
  }
  const turn: ActivityTurn = {
    key: draft.key,
    live,
    firstBubble: draft.firstBubble,
    entries,
    answerIndex: answerAt,
    cardIndex,
    rows,
    finalAnswer:
      final === null
        ? null
        : { key: `part:${final.part.key}`, messageKey: final.messageKey, part: final.part },
    title,
    icon,
    lead,
    ...(live || icon === "question" || times.endedAt === null
      ? { startedAt: draft.startedAt, endedAt: null }
      : times),
    liveStep,
    liveLead,
    plan,
    hasContent,
    stepsInTitle,
    saved: summaries.some((entry) => entry.facts?.edit?.status === "saved"),
    savedRevision: lastSavedRevision(summaries),
    visiblyInProgress,
  };
  if (live)
    streamIndexes.set(turn, {
      entryAt: new Map(entries.map((entry, index) => [entry.key, index])),
      rowAt: new Map(rows.map((row, index) => [row.toolCallId, index])),
      running: running !== undefined,
      stepRow: running?.row.toolCallId ?? null,
      stepTitle,
      writers,
      thinkers,
    });
  return turn;
}

/** A part that streams reply text with words in it: 1, else 0. */
function writes(part: HelmPart): number {
  return part.kind === "text" && !part.final && !blank(part.text) ? 1 : 0;
}

/** A part that streams thinking with words in it, or redacted thinking: 1, else 0. */
function thinks(part: HelmPart): number {
  return part.kind === "thinking" && !part.final && (part.redacted || !blank(part.text)) ? 1 : 0;
}

const blank = (text: string): boolean => text.trim() === "";

/**
 * What a delta that continues a live turn (`streamedTurn`) reads of how the turn was built, instead
 * of walking its messages again.
 */
interface StreamIndex {
  /** Each entry's index in `entries`, by its key. */
  readonly entryAt: ReadonlyMap<string, number>;
  /** Each row's index in `rows`, by its tool call id. */
  readonly rowAt: ReadonlyMap<string, number>;
  /** A row runs. */
  readonly running: boolean;
  /** The call of the running row whose label is the live step; null when none is. */
  readonly stepRow: string | null;
  /** The title is the live step. */
  readonly stepTitle: boolean;
  /** The parts that stream reply text (`writes`) and thinking (`thinks`). */
  readonly writers: number;
  readonly thinkers: number;
}

const streamIndexes = new WeakMap<ActivityTurn, StreamIndex>();

/**
 * The open reply's new version changes only what a delta changes: its parts and `usage` (no turn
 * reads it). Its stop reason, error, retry and timestamp stay: a reply's end builds the turn again,
 * since the reply before it words its stop line from the next reply's stop reason.
 */
function sameReply(a: HelmAssistantMessage, b: HelmAssistantMessage): boolean {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = Object.keys(right);
  return (
    keys.length === Object.keys(left).length &&
    keys.every((key) => key === "parts" || key === "usage" || left[key] === right[key])
  );
}

/** A reply as Pi opens it after one that ended for its calls: no parts, no error, no retry. */
function openedReply(message: HelmMessage | undefined, after: HelmMessage | undefined): boolean {
  return (
    message?.role === "assistant" &&
    message.parts.length === 0 &&
    message.stopReason === "pending" &&
    message.errorMessage === undefined &&
    message.retry === undefined &&
    message.willRetry === undefined &&
    after?.role === "assistant" &&
    after.stopReason === "toolUse"
  );
}

/**
 * The live turn `prior` continued by a change to its open reply (BUGS #6621), or null for any
 * other change, which builds the turn again. The reducer keeps every other message, and each part
 * a change did not touch, by identity, so this reads only the reply's changed parts:
 *
 * - a reply opening after one that ended for its calls, which shows nothing yet;
 * - text or thinking that starts, grows or ends: a blank part shows nothing; one that shows takes
 *   its new part; a last part that comes to show is the final answer (when the turn has none) or
 *   the last entry (thinking);
 * - a call with no final result that keeps its name and nested calls and stays running: its row
 *   takes its new label and stream; a new last call of a turn that has a row is the last row and
 *   entry, and runs as the live step; a final answer before it becomes a text entry.
 *
 * None of them changes a row's facts or where an earlier entry sits, so resolutions, the summary,
 * the plan and whether the turn has a card stand. Text or thinking that starts or stops streaming
 * changes what is in progress and, with no tool running, whether the live step is "Writing…".
 * Equal to building the turn again.
 */
function streamedTurn(
  prior: ActivityTurn,
  next: TurnBasis,
  questions: ReadonlyMap<string, HelmQuestion>,
): ActivityTurn | null {
  const basis = turnBases.get(prior);
  const index = streamIndexes.get(prior);
  if (basis === undefined || index === undefined || !next.live || !sameContext(basis, next))
    return null;
  const count = basis.messages.length;
  const grown = next.messages.length - count;
  if (grown !== 0 && grown !== 1) return null;
  for (let at = 0; at < count - 1; at += 1)
    if (basis.messages[at] !== next.messages[at]) return null;
  const was = basis.messages[count - 1];
  const now = next.messages[count - 1];
  if (grown === 1) return was === now && openedReply(next.messages[count], was) ? prior : null;
  if (
    was?.role !== "assistant" ||
    now?.role !== "assistant" ||
    !sameReply(was, now) ||
    // A stop entry holds its message.
    index.entryAt.has(`stop:${was.key}`) ||
    now.parts.length < was.parts.length ||
    now.parts.length > was.parts.length + 1
  )
    return null;
  let { rows, entries, finalAnswer, liveStep, liveLead, title, icon, hasContent } = prior;
  let { entryAt, rowAt, writers, thinkers, stepRow, running } = index;
  // Whether the turn has a card, which no change here makes or takes away.
  const card = prior.title !== null || prior.plan !== null;
  const setEntry = (key: string, change: (entry: ActivityEntry) => ActivityEntry): boolean => {
    const at = entryAt.get(key);
    if (at === undefined) return false;
    if (entries === prior.entries) entries = entries.slice();
    (entries as ActivityEntry[])[at] = change(entries[at]!);
    return true;
  };
  // The new last entry: after every other, and after the card's place.
  const addEntry = (entry: ActivityEntry): void => {
    if (entryAt === index.entryAt) entryAt = new Map(entryAt);
    (entryAt as Map<string, number>).set(entry.key, entries.length);
    entries = [...entries, card ? entry : ({ ...entry, fold: false } as ActivityEntry)];
    hasContent = true;
  };
  const last = now.parts.length - 1;
  for (const [at, part] of now.parts.entries()) {
    const old: HelmPart | undefined = was.parts[at];
    if (old === part) continue;
    if (old !== undefined && (old.kind !== part.kind || old.key !== part.key)) return null;
    const key = `part:${part.key}`;
    if (part.kind === "text" && (old === undefined || old.kind === "text")) {
      const shows = !blank(part.text);
      const showed = old !== undefined && !blank(old.text);
      writers += writes(part) - (old === undefined ? 0 : writes(old));
      if (showed !== shows) {
        // Text after every call, with no answer before it: the final answer.
        if (showed || at !== last || finalAnswer !== null) return null;
        finalAnswer = { key, messageKey: now.key, part };
        hasContent = true;
      } else if (!shows) continue;
      else if (finalAnswer?.part === old) finalAnswer = { ...finalAnswer, part };
      else if (!setEntry(key, (entry) => ({ ...entry, part }) as ActivityEntry)) return null;
    } else if (part.kind === "thinking" && (old === undefined || old.kind === "thinking")) {
      const shows = part.redacted || !blank(part.text);
      const showed = old !== undefined && (old.redacted || !blank(old.text));
      thinkers += thinks(part) - (old === undefined ? 0 : thinks(old));
      if (showed !== shows) {
        if (showed || at !== last) return null;
        const messageKey = now.key;
        addEntry({ kind: "thinking", key, fold: true, messageKey, part });
      } else if (shows && !setEntry(key, (entry) => ({ ...entry, part }) as ActivityEntry))
        return null;
    } else if (part.kind === "tool" && (old === undefined || old.kind === "tool")) {
      if (
        hasFinalResult(part) ||
        isPlanCall(part) ||
        (old !== undefined &&
          (old.toolCallId !== part.toolCallId ||
            old.toolName !== part.toolName ||
            old.nestedCalls !== part.nestedCalls))
      )
        return null;
      if (old === undefined) {
        // A new call: the last row, so it runs as the live step. A final answer, last of all, is
        // text before it.
        if (
          at !== last ||
          rows.length === 0 ||
          (finalAnswer !== null && prior.answerIndex !== entries.length) ||
          (part.nestedCalls?.length ?? 0) > 0
        )
          return null;
        if (finalAnswer !== null) {
          const { key: textKey, messageKey, part: text } = finalAnswer;
          addEntry({ kind: "text", key: textKey, fold: true, messageKey, part: text });
          finalAnswer = null;
        }
        const draft: RowDraft = { part, facts: null, nested: [], resolution: null };
        const row = rowOf(draft, [], true, questions).row;
        if (row.view.state !== "running") return null;
        if (rowAt === index.rowAt) rowAt = new Map(rowAt);
        (rowAt as Map<string, number>).set(part.toolCallId, rows.length);
        rows = [...rows, row];
        addEntry({ kind: "row", key: `tool:${part.toolCallId}`, fold: !row.open, row });
        running = true;
        stepRow = part.toolCallId;
        liveLead = { kind: "tool", toolName: part.toolName };
        liveStep = row.view.label;
        if (index.stepTitle) title = liveStep;
        if (row.question) icon = "question";
        continue;
      }
      const rowIndex = rowAt.get(part.toolCallId);
      const before = rowIndex === undefined ? undefined : rows[rowIndex];
      if (before === undefined) return null;
      const draft: RowDraft = { part, facts: null, nested: [], resolution: null };
      const row = keptRow(rowOf(draft, before.nested, true, questions).row, before);
      // A running call's `open`, `question` and `input` read only the open questions, which the
      // basis holds, and its nested rows, which stay the same objects.
      if (row.view.state !== "running" || before.view.state !== "running") return null;
      if (row === before) continue;
      if (rows === prior.rows) rows = rows.slice();
      (rows as ActivityRow[])[rowIndex!] = row;
      if (!setEntry(`tool:${part.toolCallId}`, (entry) => ({ ...entry, row }) as ActivityEntry))
        return null;
      if (stepRow === part.toolCallId) {
        liveStep = row.view.label;
        if (index.stepTitle) title = liveStep;
      }
    } else return null;
  }
  // With no tool running, Pi not compacting and no retry waiting, the model writes or thinks: its
  // reply is open, so it has started.
  const kind = writers > 0 ? "writing" : "thinking";
  if ((liveLead?.kind === "writing" || liveLead?.kind === "thinking") && liveLead.kind !== kind) {
    liveLead = { kind };
    liveStep = LIVE_WORDS[kind];
    if (index.stepTitle) title = liveStep;
  }
  const visiblyInProgress = running || writers > 0 || thinkers > 0;
  if (
    rows === prior.rows &&
    entries === prior.entries &&
    finalAnswer === prior.finalAnswer &&
    liveLead === prior.liveLead &&
    writers === index.writers &&
    thinkers === index.thinkers
  )
    return prior;
  // An entry added after the card's place moves where the answer sits, and with no card, the card.
  const answerIndex = finalAnswer === null ? entries.length : prior.answerIndex;
  const turn: ActivityTurn = {
    ...prior,
    entries,
    answerIndex,
    cardIndex: card ? prior.cardIndex : answerIndex,
    rows,
    finalAnswer,
    title,
    icon,
    liveStep,
    liveLead,
    hasContent,
    visiblyInProgress,
  };
  streamIndexes.set(turn, { ...index, entryAt, rowAt, running, stepRow, writers, thinkers });
  return turn;
}

/** The accepted revision of the last saved project write among `summaries`; null for none. */
function lastSavedRevision(summaries: readonly RowSummary[]): string | null {
  for (let index = summaries.length - 1; index >= 0; index -= 1) {
    const revision = summaries[index]!.facts?.edit?.revision;
    if (revision !== undefined) return revision;
  }
  return null;
}

/** Stop reasons that end a run's turn; Pi retries after `error` within the same run. */
const ENDED = new Set<HelmAssistantMessage["stopReason"]>(["stop", "aborted", "length"]);

/**
 * While Pi runs, the last turn is the running one unless it ended: between `agent_start` and the
 * new prompt's user message the previous turn is still last. It runs when its last assistant has
 * not ended, when no assistant answered the user message that started it, or when a person's
 * Retry record follows its last reply (a Continue's re-run of a stopped reply).
 */
function runsWithPi(turn: TurnDraft): boolean {
  if (turn.closed) return false;
  const last = turn.lastAssistant;
  const latest = turn.messages.at(-1);
  if (latest !== undefined && isPersonRetry(latest)) return true;
  return last === null ? turn.firstBubble !== null : !ENDED.has(last.stopReason);
}

/** What a turn was built from; `turnActivity` returns the previous object while it is unchanged. */
interface TurnBasis {
  readonly firstBubble: HelmUserMessage | null;
  readonly messages: readonly HelmMessage[];
  readonly live: boolean;
  /** The conversation's open question ids, sorted and joined. */
  readonly questions: string;
  /** The ids of the held dependency changes whose ending is known, sorted and joined. */
  readonly endings: string;
  readonly openRecord: HelmClassifierRecordV1 | undefined;
  /** Pi compacts the context while this turn, Pi's, is live. */
  readonly compacting: boolean;
  /** Its bounds, which a later run's record can change while its messages stay. */
  readonly times: TurnTimes;
  /**
   * The turn before, as this build made it: a turn may read the one before (a plan's open tasks
   * carry over a turn), so it is kept only while that turn is kept too. The streaming turn is the
   * last, so a delta still keeps every turn before it.
   */
  readonly before: ActivityTurn | null;
}

const turnBases = new WeakMap<ActivityTurn, TurnBasis>();

function sameBasis(basis: TurnBasis | undefined, next: TurnBasis): boolean {
  return (
    basis !== undefined &&
    sameContext(basis, next) &&
    basis.messages.length === next.messages.length &&
    basis.messages.every((message, index) => message === next.messages[index])
  );
}

/** Two bases agree on everything but their messages. */
function sameContext(basis: TurnBasis, next: TurnBasis): boolean {
  return (
    basis.firstBubble === next.firstBubble &&
    basis.live === next.live &&
    basis.questions === next.questions &&
    basis.endings === next.endings &&
    basis.openRecord === next.openRecord &&
    basis.compacting === next.compacting &&
    basis.times.startedAt === next.times.startedAt &&
    basis.times.endedAt === next.times.endedAt &&
    basis.before === next.before
  );
}

/**
 * The conversation as turns (plan section 4): a user message or a classifier record starts one,
 * a steer continues one, and a set `classifierTurn` is its own live turn, so a running classifier
 * never marks the turn before it as running.
 *
 * `previous` is an earlier result for the same conversation. A turn whose messages are the same
 * objects, and whose `live`, `compacting`, the open questions and the open classifier record are
 * unchanged, comes back as the same object: the reducer keeps unchanged messages by identity, so a
 * streamed delta re-creates only the turn it lands in. Within that turn a row or entry equal to the one
 * before keeps its object (`keptRow`), so only what changed re-renders.
 */
export function turnActivity(
  input: TurnActivityInput,
  previous: readonly ActivityTurn[] = [],
): readonly ActivityTurn[] {
  const built = builds.get(input.messages);
  if (built !== undefined && sameInput(built.input, input)) return built.turns;
  const turns = buildTurns(input, previous);
  builds.set(input.messages, { input, turns });
  return turns;
}

/**
 * The turns built from each messages array, with the rest of their input. Helm's transcript and
 * its dock build turns from the same conversation state on every streamed delta; the view that
 * builds second takes the first's turns instead of finishing the live turn again. A build depends
 * only on its input (`previous` keeps objects, never values), so the turns are the ones it would
 * build itself.
 */
const builds = new WeakMap<
  readonly HelmMessage[],
  { readonly input: TurnActivityInput; readonly turns: readonly ActivityTurn[] }
>();

function sameInput(a: TurnActivityInput, b: TurnActivityInput): boolean {
  return (
    a.openQuestions === b.openQuestions &&
    a.classifierWaiting === b.classifierWaiting &&
    a.classifierTurn === b.classifierTurn &&
    a.running === b.running &&
    (a.compacting === true) === (b.compacting === true) &&
    (a.dependencyEndings ?? NO_ENDINGS) === (b.dependencyEndings ?? NO_ENDINGS)
  );
}

function buildTurns(
  input: TurnActivityInput,
  previous: readonly ActivityTurn[],
): readonly ActivityTurn[] {
  const { turns: drafts, replies } = segment(input.messages);
  const live = new Set<number>();
  const classifier = input.classifierTurn;
  // A classifier turn hides Pi's turn unless it handed its request to Pi.
  if (
    input.running &&
    drafts.length > 0 &&
    (classifier === null || classifier.stage === "handing-off") &&
    runsWithPi(drafts.at(-1)!)
  )
    live.add(drafts.length - 1);
  if (classifier !== null) {
    const turnId = classifier.turnId;
    const recorded = drafts.findIndex((draft) => draft.recordTurnId === turnId);
    if (recorded >= 0) live.add(recorded);
    else {
      drafts.push({
        key: `classifier:${turnId}`,
        startedAt: null,
        firstBubble: null,
        messages: [],
        closed: true,
        recordTurnId: turnId,
        starter: true,
        lastAssistant: null,
      });
      live.add(drafts.length - 1);
    }
  }
  const questions = new Map(input.openQuestions.map((question) => [question.toolCallId, question]));
  const questionKey = [...questions.keys()].sort().join("\n");
  const endings = input.dependencyEndings ?? NO_ENDINGS;
  const endingKey = [...endings.keys()].sort().join("\n");
  const openRecord = openClassifierQuestion(input.messages, input.classifierWaiting);
  const earlier = new Map(previous.map((turn) => [turn.key, turn]));
  let before: ActivityTurn | null = null;
  // Open tasks carry one turn: from the plan the previous Pi turn set itself. A classifier turn
  // sets no plan and is passed over. A kept turn's plan is read only when a turn after it is
  // finished again; `before` in the basis keeps every turn after a re-created one re-created.
  let lastPi: TurnDraft | null = null;
  return drafts.map((draft, index) => {
    const classifierTurn = draft.recordTurnId !== null;
    const basis: TurnBasis = {
      firstBubble: draft.firstBubble,
      messages: draft.messages,
      live: live.has(index),
      questions: questionKey,
      endings: endingKey,
      openRecord,
      compacting: input.compacting === true && live.has(index) && !classifierTurn,
      times: turnTimes(draft, drafts[index - 1] ?? null, replies),
      before,
    };
    const priorPi = lastPi;
    if (!classifierTurn) lastPi = draft;
    const kept = earlier.get(draft.key);
    if (kept !== undefined && sameBasis(turnBases.get(kept), basis)) return (before = kept);
    const turn =
      (kept === undefined ? null : streamedTurn(kept, basis, questions)) ??
      finishTurn(
        draft,
        basis.times,
        basis.live,
        questions,
        openRecord,
        classifierTurn ? null : lastPlanCallOf(draft.messages),
        classifierTurn || priorPi === null ? null : lastPlanCallOf(priorPi.messages),
        kept,
        basis.compacting,
        endings,
      );
    turnBases.set(turn, basis);
    return (before = turn);
  });
}

/**
 * The text of the one status region beside the log (`BD:1300-1302`): the live step of a live turn
 * that has nothing but its bubbles ("Starting…", then "Thinking…"), else empty. Karst has no status
 * channel, so the live line's later words stay visual.
 */
export function liveStatusText(turns: readonly ActivityTurn[]): string {
  return turns.find((turn) => turn.live && !turn.hasContent)?.liveStep ?? "";
}
