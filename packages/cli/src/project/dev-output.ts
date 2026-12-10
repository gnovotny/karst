/**
 * `karst start` activity output.
 *
 * One formatter serves both outputs: the terminal line a watching person reads, and the
 * `.karst/logs/activity.log` line an agent greps. The renderer computes the delivery duration
 * once and hands the finished text to both sinks, so the file and the terminal cannot drift.
 *
 * Presentation borrowed from Next.js and Vite; both are MIT, and their notice is below.
 *
 * - The prefix symbols are COPIED from Next.js `packages/next/src/build/output/log.ts`
 *   (`prefixes`): `○` wait, `✓` event, `⚠` warn, `⨯` error, bold, in white/green/yellow/red.
 * - `durationToString` is ADAPTED from Next.js `packages/next/src/build/duration-to-string.ts`.
 *   Upstream takes seconds and switches at two minutes (minutes, one decimal), forty seconds
 *   (whole seconds) and two seconds (one decimal, else milliseconds). Those thresholds are
 *   upstream's; this implementation takes milliseconds and is written here.
 * - The `HH:MM:SS` prefix and the identical-line `(xN)` counter are ADAPTED from Vite
 *   `packages/vite/src/node/logger.ts` (`getTimeFormatter`, `sameCount`). Vite formats the time
 *   with `Intl.DateTimeFormat`, which is locale dependent, so this pads the local clock fields
 *   instead; and the counter is appended on a new line rather than by rewriting the previous one,
 *   because this stream is append-only.
 *
 * MIT License. Copyright (c) 2024 Vercel, Inc. (Next.js).
 * MIT License. Copyright (c) 2019-present, VoidZero Inc. and Vite contributors (Vite).
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
 * BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import { readFileSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import pc from "picocolors";
import { shortRevisionId } from "@karst/authoring/project-history-metadata";
import type {
  ProjectActivityDiagnosticV1,
  ProjectActivityEventV1,
  ProjectActivityUiBoundaryV1,
  ProjectControlStatus,
} from "@karst/project-service";

/**
 * The facts a person watching `karst start` acts on, keyed by topic. `karst inspect` stays the
 * complete status; nothing here is a second source of truth.
 */
export function summarizeProjectStatus(status: ProjectControlStatus): ReadonlyMap<string, string> {
  const facts = new Map<string, string>();
  facts.set(
    "revision",
    status.session.kind === "accepted" ? String(status.session.head.seq) : status.session.kind,
  );

  const delivery = status.delivery;
  if (delivery.kind === "served")
    facts.set("delivery", `serving revision ${delivery.acceptedHead.seq}`);
  if (delivery.kind === "pending") {
    facts.set("delivery", `preparing revision ${delivery.acceptedHead.seq} (${delivery.stage})`);
  }
  if (delivery.kind === "held") {
    facts.set(
      "delivery",
      `held revision ${delivery.acceptedHead.seq} at ${delivery.stage}: ` +
        `${delivery.diagnostic.code} ${delivery.diagnostic.message}`,
    );
  }

  const application = status.application;
  if (application.kind === "active") facts.set("application", "active");
  if (application.kind === "inactive")
    facts.set("application", `inactive (${application.lifecycleState})`);
  if (application.kind === "unavailable")
    facts.set("application", `unavailable (${application.reason})`);

  facts.set("database", `${status.data.database.kind} ${status.data.database.state}`);
  const agent = status.agent;
  facts.set(
    "agent",
    agent.kind === "none"
      ? "none"
      : `${agent.count === 1 ? "" : `${agent.count} `}attached (${Object.entries(agent.presets)
          .map(([preset, count]) => (agent.count === 1 ? preset : `${preset} ${String(count)}`))
          .join(", ")})`,
  );

  const confirmation = status.confirmation;
  const confirmable =
    confirmation.kind === "required"
      ? [confirmation.patchId]
      : confirmation.kind === "database-cleanup" || confirmation.kind === "dependency-change"
        ? [confirmation.operationId]
        : confirmation.kind === "agent-working-draft"
          ? // Misfit rows are answered with one choice each, rename questions with one answer each.
            confirmation.operations.map((operation) =>
              operation.classification.renameQuestions !== undefined
                ? `${operation.operationId} (lists ${operation.classification.renameQuestions.length} rename question(s) to answer with --renames)`
                : operation.classification.misfits === undefined
                  ? operation.operationId
                  : `${operation.operationId} (lists ${operation.classification.misfits.length} misfit(s) to answer with --choices)`,
            )
          : [];
  if (confirmable.length > 0) {
    facts.set(
      "confirmation",
      `${confirmation.kind} waiting; run: ${confirmable
        .map((id) => `karst confirm ${id}`)
        .join(" | ")}`,
    );
  }

  if (status.configuration.state !== "current") {
    facts.set(
      "configuration",
      `${status.configuration.state}; restart karst start to apply karst.config.json`,
    );
  }
  for (const diagnostic of status.diagnostics) {
    facts.set(`diagnostic ${diagnostic.code}`, diagnostic.message);
  }
  return facts;
}

/** One `key: value` line per summarized fact, in insertion order. */
export function renderStartupFacts(facts: ReadonlyMap<string, string>): readonly string[] {
  const lines: string[] = [];
  for (const [key, value] of facts) {
    lines.push(
      key.startsWith("diagnostic ")
        ? `diagnostic: ${key.slice("diagnostic ".length)} ${value}`
        : `${key}: ${value}`,
    );
  }
  return lines;
}

/** Adapted from Next's `durationToString`; see the file header. */
export function durationToString(durationMs: number): string {
  if (durationMs >= 120_000) return `${(durationMs / 60_000).toFixed(1)}min`;
  if (durationMs >= 40_000) return `${Math.round(durationMs / 1000)}s`;
  if (durationMs >= 2000) return `${(durationMs / 1000).toFixed(1)}s`;
  return `${Math.round(durationMs)}ms`;
}

/** The four Next.js prefixes this output uses. */
type ActivityTone = "wait" | "event" | "warn" | "error";

export interface ActivityColors {
  readonly symbol: (tone: ActivityTone) => string;
  readonly time: (text: string) => string;
  readonly count: (text: string) => string;
}

const SYMBOLS: Readonly<Record<ActivityTone, string>> = Object.freeze({
  wait: "○",
  event: "✓",
  warn: "⚠",
  error: "⨯",
});

/**
 * `picocolors` already honours `NO_COLOR`, `FORCE_COLOR`, TTY and `CI` in `isColorSupported`, so no
 * separate gate is written; `enabled` exists so a test can pin either state.
 */
export function createColors(enabled: boolean = pc.isColorSupported): ActivityColors {
  const colors = pc.createColors(enabled);
  const paint: Readonly<Record<ActivityTone, (text: string) => string>> = Object.freeze({
    wait: (text) => colors.white(colors.bold(text)),
    event: (text) => colors.green(colors.bold(text)),
    warn: (text) => colors.yellow(colors.bold(text)),
    error: (text) => colors.red(colors.bold(text)),
  });
  return Object.freeze({
    symbol: (tone: ActivityTone) => paint[tone](SYMBOLS[tone]),
    time: (text: string) => colors.dim(text),
    count: (text: string) => colors.yellow(text),
  });
}

export interface FormattedActivity {
  /** The uncoloured, symbol-free line body. The log writes this text after its stamp and symbol. */
  readonly text: string;
  /** What the terminal line omits: record ids, operation ids, repairs, step durations. */
  readonly detail?: Readonly<Record<string, unknown>>;
  /** Whether a person watching the terminal needs this line. */
  readonly terminal: boolean;
  readonly tone: ActivityTone;
}

function codedText(diagnostic: ProjectActivityDiagnosticV1 | undefined): string {
  if (diagnostic === undefined) return "";
  // Client messages often repeat their code (`KST_SIGNAL_STATE_REINITIALIZED: …`); print the code once.
  const message = diagnostic.message.startsWith(`${diagnostic.code}: `)
    ? diagnostic.message.slice(diagnostic.code.length + 2)
    : diagnostic.message;
  return `: ${diagnostic.code} ${message}`;
}

/** What each closed KST_SIGNAL_STATE_REINITIALIZED reset reason means for the person reading the line. */
const CONTINUITY_RESET_TEXT: Readonly<Record<string, string>> = Object.freeze({
  "unmatched-source":
    "no live value at this place before the update (not mounted, or now under a different parent)",
  "unmatched-target": "the value has no counterpart after the update",
  "explicit-policy-reset": "the source asks for a reset",
  "untagged-creation": "the compiler could not tag this state",
  "ambiguous-origin": "the state's place is not unique",
  "non-bijective-origin": "several values claim this place",
  "kind-incompatible": "not a transferable kind of state",
  "state-incompatible": "its shape changed",
  "capture-budget-exceeded": "too large or not plain data to copy",
  "function-value": "the value is a function",
  "dynamic-key-changed": "its list key changed",
  "retained-chain-reset": "the update follows a failed one",
});

/** KST_ROLLBACK_STATE_REINITIALIZED's meanings where they differ from KST_SIGNAL_STATE_REINITIALIZED's (diagnostics.md KST_ROLLBACK_STATE_REINITIALIZED row). */
const ROLLBACK_RESET_TEXT: Readonly<Record<string, string>> = Object.freeze({
  "unmatched-source": "nothing was captured under that identity",
  "untagged-creation": "the installed plan does not list it",
  "ambiguous-origin": "its place is not single-shot, or it was re-created before restore",
  "state-incompatible": "the captured value was refused",
});

/** Places named per reason on the terminal line; the log detail keeps every row. */
const CONTINUITY_PLACES_SHOWN = 3;

/**
 * KST_SIGNAL_STATE_REINITIALIZED (after an update) and KST_ROLLBACK_STATE_REINITIALIZED (after a failed one) are informational: some state values
 * started from their initializers. One line names how many, where and why, grouped by reason.
 */
function continuityText(
  code: string,
  params: Readonly<Record<string, unknown>>,
): string | undefined {
  const total = Number(params.totalResets);
  const rows = params.resets;
  if (
    !Number.isSafeInteger(total) ||
    !Array.isArray(rows) ||
    !rows.every((row) => typeof row === "string")
  )
    return undefined;
  const byReason = new Map<string, string[]>();
  for (const row of rows as string[]) {
    const split = row.lastIndexOf("|");
    const reason = split < 0 ? "unknown" : row.slice(split + 1);
    byReason.set(reason, [...(byReason.get(reason) ?? []), split < 0 ? row : row.slice(0, split)]);
  }
  const explain = (reason: string): string =>
    (code === "KST_ROLLBACK_STATE_REINITIALIZED" ? ROLLBACK_RESET_TEXT[reason] : undefined) ??
    CONTINUITY_RESET_TEXT[reason] ??
    `see the ${code} reasons`;
  const groups = [...byReason].map(([reason, places]) => {
    const more = places.length - CONTINUITY_PLACES_SHOWN;
    return (
      `${reason} (${explain(reason)}): ${places.slice(0, CONTINUITY_PLACES_SHOWN).join(", ")}` +
      (more > 0 ? ` and ${String(more)} more` : "")
    );
  });
  const unlisted = total - rows.length;
  if (unlisted > 0) groups.push(`${String(unlisted)} not listed`);
  const values = total === 1 ? "1 state value" : `${String(total)} state values`;
  const what =
    code === "KST_SIGNAL_STATE_REINITIALIZED"
      ? `${values} reset instead of carried over`
      : `${values} restored from their initializers after a failed update`;
  return `${what} (${code})${groups.length === 0 ? "" : ` — ${groups.join("; ")}`}`;
}

/** `app.tsx#Page@s3`: the declaration slot and its site occurrence. */
function boundaryText(boundary: ProjectActivityUiBoundaryV1): string {
  return `${boundary.declarationSlot}@${boundary.siteId}`;
}

const BOOTSTRAP_FAILURE_TEXT: Readonly<
  Record<Extract<ProjectActivityEventV1, { kind: "ui-bootstrap-failed" }>["outcome"], string>
> = Object.freeze({
  "failure-document": "ssr failed; served the failure document",
  "csr-fallback": "ssr failed; served the client render",
  "refused-after-shell": "ssr bootstrap refused after the shell",
  incomplete: "ssr document ended before its terminal record",
});

function diagnosticDetail(
  diagnostics: readonly ProjectActivityDiagnosticV1[],
): Readonly<Record<string, unknown>> {
  const repairs = diagnostics
    .filter((diagnostic) => diagnostic.repair !== undefined)
    .map((diagnostic) => diagnostic.repair);
  const rest = diagnostics.slice(1).map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`);
  return {
    ...(repairs.length === 0 ? {} : { repair: repairs.length === 1 ? repairs[0] : repairs }),
    ...(rest.length === 0 ? {} : { more: rest }),
  };
}

function omitEmpty(
  detail: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  const entries = Object.entries(detail).filter(([, value]) => value !== undefined);
  return entries.length === 0 ? undefined : Object.freeze(Object.fromEntries(entries));
}

function formatted(
  text: string,
  tone: ActivityTone,
  terminal: boolean,
  detail?: Readonly<Record<string, unknown>>,
): FormattedActivity {
  const kept = detail === undefined ? undefined : omitEmpty(detail);
  return Object.freeze({ text, tone, terminal, ...(kept === undefined ? {} : { detail: kept }) });
}

/**
 * The single formatter for both outputs. The `serving` duration suffix is added by the renderer,
 * which owns the elapsed time; everything else about a line is decided here.
 */
export function formatActivity(event: ProjectActivityEventV1): FormattedActivity {
  switch (event.kind) {
    case "delivery-started":
      return formatted(
        `revision ${event.revision} accepted (${shortRevisionId(event.acceptedRevisionId, event.shortLength)})`,
        "wait",
        true,
        { record: event.acceptedRecordId, revisionId: event.acceptedRevisionId },
      );
    case "delivery-step":
      return formatted(
        `revision ${event.revision} ${event.step} (${durationToString(event.elapsedMs)})`,
        "event",
        false,
        { record: event.acceptedRecordId },
      );
    case "serving":
      return formatted(`revision ${event.revision} serving`, "event", true, {
        record: event.acceptedRecordId,
        revisionId: event.acceptedRevisionId,
        publication: event.publicationRef,
        version: event.versionId,
      });
    case "delivery-held":
      return formatted(
        `revision ${event.revision} held at ${event.stage}` +
          `: ${event.diagnostic.code} ${event.diagnostic.message}`,
        "error",
        true,
        { record: event.acceptedRecordId, repair: event.diagnostic.repair },
      );
    case "workspace-status":
      return formatted(
        `workspace save ${event.phase}${codedText(event.diagnostics[0])}`,
        event.diagnostics.length === 0 ? "event" : "error",
        true,
        diagnosticDetail(event.diagnostics),
      );
    case "authoring-refused":
      return formatted(
        `authoring ${event.outcome}${codedText(event.diagnostics[0])}`,
        "error",
        true,
        { operation: event.operationId, ...diagnosticDetail(event.diagnostics) },
      );
    case "history-metadata-settled":
      return formatted(`history ${event.operation.replaceAll("-", " ")} settled`, "event", true, {
        operation: event.operationId,
        observationVersion: event.observationVersion,
      });
    case "confirmation-required":
      return formatted(
        `confirmation needed (${event.source}): karst confirm ${event.operationId}` +
          (event.renameQuestions === undefined
            ? ""
            : ` (lists ${String(event.renameQuestions)} rename question(s) to answer with --renames)`) +
          (event.misfits === undefined
            ? ""
            : ` (lists ${String(event.misfits)} misfit(s) to answer with --choices)`),
        "warn",
        true,
        {
          operation: event.operationId,
          reasons: event.reasons,
          ...(event.misfits === undefined ? {} : { misfits: event.misfits }),
          ...(event.renameQuestions === undefined
            ? {}
            : { renameQuestions: event.renameQuestions }),
        },
      );
    case "confirmation-resolved":
      return formatted(`confirmation ${event.resolution} (${event.source})`, "event", true, {
        operation: event.operationId,
      });
    case "agent-attached":
      // Every attachment names its conversation, preset, instruction set and the prompt file it was sent.
      return formatted("agent attached", "event", true, {
        attachment: event.attachmentId,
        conversation: event.conversation ?? "terminal",
        preset: event.preset,
        instructionSet: event.instructionSet,
        prompt: event.promptDigest,
      });
    case "agent-detached":
      return formatted(`agent ${event.reason}`, "event", true, {
        attachment: event.attachmentId,
        conversation: event.conversation ?? "terminal",
        preset: event.preset,
      });
    case "agent-editing":
      return formatted(
        event.editing ? "agent editing: Studio edits wait" : "agent editing ended",
        "event",
        false,
      );
    case "host-process":
      return formatted(`server process ${event.disposition}`, "event", false, {
        pid: event.processId,
      });
    case "browser-release-broadcast":
      return formatted(`browser release broadcast (${event.browsers} connected)`, "event", false);
    case "browser-client-state":
      // `reloading` is transient and its replacement's `installed` names it; only `held` warns.
      // Browser and version ids go to the log only.
      return formatted(
        event.outcome === "installed"
          ? event.reloadedFrom !== undefined
            ? "client reloaded"
            : event.attached === true
              ? "client attached"
              : "client updated"
          : event.outcome === "reloading"
            ? `client reloading (${event.reason ?? "reason unknown"})`
            : "client held the new version",
        event.outcome === "held" ? "warn" : "event",
        true,
        {
          browser: event.browserClientId,
          reloadedFrom: event.reloadedFrom,
          version: event.candidateVersionId,
          running: event.outcome === "installed" ? undefined : event.runningVersionId,
          project: event.projectId,
          cursor: event.cursor,
          // Where the time went: the service's issue to the report, and the page's install from
          // taking the cursor to applied.
          issuedToInstalledMs: event.issuedToInstalledMs,
          receivedToAppliedMs: event.receivedToAppliedMs,
          visibility: event.visibility,
          blockedBeforeReceivedMs: event.blockedBeforeReceivedMs,
        },
      );
    case "ssr-pending-activation":
      return formatted(
        `ssr pending activation${codedText(event.diagnostic)}`,
        "warn",
        true,
        diagnosticDetail([event.diagnostic]),
      );
    case "ui-bootstrap-failed":
      return formatted(
        `${BOOTSTRAP_FAILURE_TEXT[event.outcome]}` +
          `${event.boundary === null ? "" : ` at ${boundaryText(event.boundary)}`}${codedText(event.diagnostic)}`,
        event.outcome === "csr-fallback" ? "warn" : "error",
        true,
        { attempt: event.attemptId, repair: event.diagnostic.repair },
      );
    case "ui-bootstrap-fragment-failed":
      return formatted(
        `ssr fragment ${boundaryText(event.boundary)} failed on the server${codedText(event.diagnostic)}`,
        "warn",
        true,
        { attempt: event.attemptId, fragment: event.fragmentId, repair: event.diagnostic.repair },
      );
    case "ui-bootstrap-handled-error":
      return formatted(
        `ssr error handled by ${event.boundary === null ? "an authored error owner" : boundaryText(event.boundary)}` +
          codedText(event.diagnostic),
        "warn",
        true,
        { attempt: event.attemptId, repair: event.diagnostic.repair },
      );
    case "ui-bootstrap-recovery":
      return event.outcome === "recovered"
        ? formatted(
            `ssr fragment ${boundaryText(event.boundary)} recovered in the browser`,
            "event",
            true,
            { attempt: event.attemptId, fragment: event.fragmentId },
          )
        : formatted(
            `ssr fragment ${boundaryText(event.boundary)} recovery unconfirmed by the browser`,
            "warn",
            true,
            { attempt: event.attemptId, fragment: event.fragmentId },
          );
    case "browser-diagnostic": {
      const stateContinuity =
        event.diagnostic.code === "KST_SIGNAL_STATE_REINITIALIZED" ||
        event.diagnostic.code === "KST_ROLLBACK_STATE_REINITIALIZED";
      const continuity = stateContinuity
        ? continuityText(event.diagnostic.code, event.params)
        : undefined;
      return formatted(
        // KST_SIGNAL_STATE_REINITIALIZED is successful continuity metadata and KST_ROLLBACK_STATE_REINITIALIZED a failed reveal's rollback report;
        // the failure itself arrives as its own row. The diagnostic wire has no severity.
        escapeControlCharacters(
          continuity !== undefined
            ? `browser ${event.browserClientId}: ${continuity}`
            : `${stateContinuity ? "browser state continuity" : "browser diagnostic"}${codedText(event.diagnostic)}`,
        ),
        stateContinuity ? "event" : "error",
        true,
        {
          attempt: event.attemptId,
          browser: event.browserClientId,
          project: event.projectId,
          version: event.versionId,
          publication: event.publicationRef,
          page: event.page,
          params: Object.keys(event.params).length === 0 ? undefined : event.params,
          repair: event.diagnostic.repair,
        },
      );
    }
    case "dependency-change":
      if (event.outcome === "held" || event.outcome === "refused") {
        return formatted(
          `dependency change ${event.outcome} (${event.origin})${codedText(event.diagnostic)}`,
          "error",
          true,
          { changeId: event.changeId, repair: event.diagnostic?.repair },
        );
      }
      if (event.outcome === "declined" || event.outcome === "superseded") {
        return formatted(`dependency change ${event.outcome} (${event.origin})`, "warn", true, {
          changeId: event.changeId,
        });
      }
      return formatted(
        event.outcome === "started"
          ? `dependency change (${event.origin}): installing`
          : event.outcome === "accepted"
            ? `dependency change accepted (${event.origin})${
                event.warnings === undefined || event.warnings.length === 0
                  ? ""
                  : `; warnings ${event.warnings.map((warning) => warning.code).join(", ")}`
              }`
            : `dependency change (${event.origin}): unchanged`,
        event.outcome === "started" ? "wait" : "event",
        event.outcome !== "started",
        { changeId: event.changeId, dependencyIdentity: event.dependencyIdentity },
      );
    case "note":
      return formatted(
        `${event.component}: ${event.message}`,
        event.level === "error" ? "error" : event.level === "warn" ? "warn" : "event",
        event.level !== "info",
        { detail: event.detail },
      );
  }
}

/** Adapted from Vite's `getTimeFormatter`; padded rather than locale formatted. */
function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function clockTime(at: Date): string {
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

/** The log stamp: a full local date-time, so a run reads without a second source. */
function logStamp(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${clockTime(at)}`;
}

/**
 * The running CLI's own version, from its package manifest — the same file `karst create` reads
 * for the release version, without that command's full-release validation, which a workspace
 * checkout deliberately fails.
 */
function cliVersion(): string {
  // The release bundles this module into `dist/`, one level below the `karst` manifest; the
  // workspace source sits two levels below `@karst/cli`'s.
  for (const relative of ["../package.json", "../../package.json"]) {
    try {
      const manifest = JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8")) as {
        readonly name?: unknown;
        readonly version?: unknown;
      };
      if (
        (manifest.name === "karst" || manifest.name === "@karst/cli") &&
        typeof manifest.version === "string"
      ) {
        return manifest.version;
      }
    } catch {
      // Try the next location.
    }
  }
  return "unknown";
}

/** One header line per run, so `grep` separates runs in the appended file. */
export function activityLogMarker(pid: number = process.pid): string {
  return `==== karst start started pid=${pid} version=${cliVersion()} ====`;
}

/** A cancellable timer; `startTimer` is injected so tests drive the 3 s rule on a fake clock. */
export interface ActivityTimer {
  cancel(): void;
}

export interface ActivityOutputEnvironment {
  /** Milliseconds since the epoch; stamps lines and measures deliveries. */
  readonly now?: () => number;
  readonly startTimer?: (callback: () => void, delayMs: number) => ActivityTimer;
  readonly colors?: ActivityColors;
  /** Appends one already-terminated line to the activity log. */
  readonly appendLog?: (path: string, text: string) => Promise<void>;
}

/** Appends, never truncates; `.karst/logs/` is created on the first append of a fresh project. */
async function nodeAppendLog(path: string, text: string): Promise<void> {
  try {
    await appendFile(path, text, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, text, "utf8");
  }
}

function nodeTimer(callback: () => void, delayMs: number): ActivityTimer {
  const handle = setTimeout(callback, delayMs);
  // A pending "still preparing" timer must never hold the process open.
  handle.unref?.();
  return { cancel: () => clearTimeout(handle) };
}

export interface ActivityOutput {
  /** Handles one event: the log always, the terminal when the line earns its place. */
  receive(event: ProjectActivityEventV1): void;
  /** Releases the terminal lines buffered while the startup block was printing. */
  release(): void;
  /** Buffers terminal lines again until {@link release}, while a restart prints its startup block. */
  hold(): void;
  /** Cancels every pending timer and resolves once every queued append has settled. */
  stop(): Promise<void>;
}

export interface ActivityOutputInput {
  readonly out: (line: string) => void;
  /** Absolute path of `.karst/logs/activity.log`; omitted disables the log. */
  readonly logPath?: string;
  /** Header line for this run, appended before the first event line. */
  readonly logMarker?: string;
  /** Where a failed append is reported; the terminal prints the note it emits. */
  readonly report?: (event: ProjectActivityEventV1) => void;
  readonly environment?: ActivityOutputEnvironment;
}

/** Deliveries are neither served nor held for this long before a line is printed (Next's rule). */
const STILL_PREPARING_MS = 3000;

/**
 * The single bus subscriber for `karst start`. It owns the elapsed time of an open delivery, so
 * both outputs receive one already-computed line instead of measuring separately; the log records
 * every event, and the renderer's noise rules (`(xN)`, a repeated `serving`) apply to the terminal
 * only, where they are what a person needs.
 */
export function createActivityOutput(input: ActivityOutputInput): ActivityOutput {
  const environment = input.environment ?? {};
  const now = environment.now ?? Date.now;
  const startTimer = environment.startTimer ?? nodeTimer;
  const colors = environment.colors ?? createColors();
  const appendLog = environment.appendLog ?? nodeAppendLog;

  const open = new Map<string, { readonly startedAtMs: number; readonly timer: ActivityTimer }>();
  const served = new Set<string>();
  let buffered: string[] | undefined = [];
  let lastLine: string | undefined;
  let repeats = 0;

  let logging = input.logPath !== undefined;
  let chain: Promise<void> = Promise.resolve();
  let reportedLogFailure = false;

  function append(line: string): void {
    const path = input.logPath;
    if (!logging || path === undefined) return;
    chain = chain
      .then(async () => {
        if (!logging) return;
        await appendLog(path, `${line}\n`);
      })
      .catch((error: unknown) => {
        // The log listener stops first, so the note it triggers cannot recurse into a failing append.
        logging = false;
        if (reportedLogFailure) return;
        reportedLogFailure = true;
        input.report?.({
          kind: "note",
          component: "activity-log",
          level: "error",
          message: `activity log append failed: ${error instanceof Error ? error.message : String(error)}`,
          detail: { path },
        });
      });
  }

  function terminal(line: FormattedActivity, at: Date): void {
    if (line.text === lastLine) {
      repeats += 1;
      const counted =
        `${colors.time(clockTime(at))} ${colors.symbol(line.tone)} ${line.text} ` +
        `${colors.count(`(x${repeats + 1})`)}`;
      write(counted);
      return;
    }
    lastLine = line.text;
    repeats = 0;
    write(`${colors.time(clockTime(at))} ${colors.symbol(line.tone)} ${line.text}`);
  }

  function write(line: string): void {
    if (buffered === undefined) input.out(line);
    else buffered.push(line);
  }

  function emit(line: FormattedActivity): void {
    const at = new Date(now());
    // One text, both sinks: the log is the same line dated, with its uncoloured symbol (Helm Logs
    // filters on it), plus the detail the terminal omits.
    const detail = line.detail === undefined ? "" : ` ${JSON.stringify(line.detail)}`;
    append(`${logStamp(at)} ${SYMBOLS[line.tone]} ${escapeLine(line.text)}${detail}`);
    if (line.terminal) terminal(line, at);
  }

  function close(recordId: string): void {
    const entry = open.get(recordId);
    if (entry === undefined) return;
    entry.timer.cancel();
    open.delete(recordId);
  }

  function receive(event: ProjectActivityEventV1): void {
    const line = formatActivity(event);
    if (event.kind === "delivery-started") {
      const recordId = event.acceptedRecordId;
      if (!open.has(recordId) && !served.has(recordId)) {
        open.set(recordId, {
          startedAtMs: now(),
          timer: startTimer(() => {
            if (!open.has(recordId)) return;
            emit(formatted(`revision ${event.revision} still preparing`, "wait", true));
          }, STILL_PREPARING_MS),
        });
      }
      emit(line);
      return;
    }
    if (event.kind === "serving") {
      const entry = open.get(event.acceptedRecordId);
      close(event.acceptedRecordId);
      // A re-entered delivery reports once on the terminal; the log still records the event.
      if (served.has(event.acceptedRecordId)) {
        emit({ ...line, terminal: false });
        return;
      }
      served.add(event.acceptedRecordId);
      const suffix = entry === undefined ? "" : ` (${durationToString(now() - entry.startedAtMs)})`;
      emit({ ...line, text: `${line.text}${suffix}` });
      return;
    }
    if (event.kind === "delivery-held") close(event.acceptedRecordId);
    emit(line);
  }

  if (input.logMarker !== undefined) append(input.logMarker);

  return Object.freeze({
    receive,
    release(): void {
      const lines = buffered ?? [];
      buffered = undefined;
      for (const line of lines) input.out(line);
    },
    hold(): void {
      buffered ??= [];
    },
    async stop(): Promise<void> {
      for (const recordId of [...open.keys()]) close(recordId);
      await chain;
    },
  });
}

/**
 * A browser's report is any caller's text, so it must not start a new terminal line or send the
 * terminal a control sequence.
 */
function escapeControlCharacters(text: string): string {
  return text.replace(
    // oxlint-disable-next-line eslint/no-control-regex -- these are the characters it removes
    /[\u0000-\u001f\u007f-\u009f]/gu,
    (character) => `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

/** The one-line rule holds whatever a message contains. */
function escapeLine(text: string): string {
  return text.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}
