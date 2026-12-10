/** Mutable user history beside immutable accepted entries. */
import type { AcceptedHistoryConnection } from "@karst/os";
import {
  nextProjectViewSelectionV1,
  parseAcceptedProjectRevisionSelectorV2,
  parseProjectMilestoneV1,
  parseProjectViewSelectionV1,
  parseStoredRevisionAnnotationV1,
  parseRevisionMetadataInputV1,
  parseRestoreProvenanceV1,
  parseRestoreDeliveryObservationV1,
  parseSourceInvocationKeyV1,
  parseRevisionOriginV1,
  parseRevisionRefV1,
  revisionIdPrefixRange,
  shortRevisionId,
  type HistoryMutationResultV1,
  type HistoryMutationV1,
  type BoundRestoreV1,
  type MilestoneHistoryPageV1,
  type MilestoneMemberHistoryPageV1,
  type ProjectMilestoneV1,
  type ProjectMilestoneSummaryV1,
  type ProjectViewSelectionV1,
  type RestoreProvenanceV1,
  type RevisionAnnotationV1,
  type RevisionOriginV1,
  type StoredRevisionAnnotationV1,
  type RevisionHistoryPageV1,
  type ResolvedRevisionMetadataV1,
  type SourceInvocationKeyV1,
} from "../project-history-metadata.js";
import type { AcceptedProjectRevisionSelectorV2 } from "../project-revision-values.js";

export const ANNOTATION_SCHEMA_STATEMENTS = Object.freeze([
  `CREATE TABLE revision_annotations (
    accepted_revision_id TEXT NOT NULL COLLATE BINARY,
    accepted_record_id TEXT NOT NULL COLLATE BINARY,
    sequence INTEGER NOT NULL UNIQUE REFERENCES accepted_entries(sequence),
    annotation_json TEXT NOT NULL,
    fallback_title TEXT NOT NULL,
    restore_operation_id TEXT UNIQUE COLLATE BINARY,
    invocation_id TEXT UNIQUE COLLATE BINARY,
    invocation_json TEXT,
    accepted_at INTEGER NOT NULL CHECK(accepted_at >= 0),
    origin TEXT NOT NULL,
    PRIMARY KEY (accepted_revision_id, accepted_record_id),
    FOREIGN KEY (accepted_revision_id, accepted_record_id)
      REFERENCES accepted_entries(accepted_revision_id, accepted_record_id)
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE revision_initial_annotations (
    accepted_revision_id TEXT NOT NULL COLLATE BINARY,
    accepted_record_id TEXT NOT NULL COLLATE BINARY,
    annotation_json TEXT NOT NULL,
    PRIMARY KEY (accepted_revision_id, accepted_record_id),
    FOREIGN KEY (accepted_revision_id, accepted_record_id)
      REFERENCES revision_annotations(accepted_revision_id, accepted_record_id)
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE history_milestones (
    id TEXT PRIMARY KEY COLLATE BINARY,
    milestone_json TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE history_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    observation_version INTEGER NOT NULL CHECK(observation_version >= 0),
    default_milestone_id TEXT COLLATE BINARY,
    view_json TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE history_operation_receipts (
    operation_id TEXT PRIMARY KEY COLLATE BINARY,
    input_json TEXT NOT NULL,
    result_json TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`,
]);

export class HistoryMetadataError extends Error {
  constructor(
    readonly reason:
      | "missing-revision"
      | "missing-milestone"
      | "stale-observation"
      | "stale-version"
      | "completed-milestone"
      | "missing-target"
      | "receipt-conflict"
      | "invalid-input"
      | "historical-mode",
    message = `history metadata: ${reason}`,
  ) {
    super(message);
    this.name = "HistoryMetadataError";
  }
}

/** The most matches a KST_HISTORY_REF_AMBIGUOUS refusal lists. */
export const HISTORY_REF_MATCHES_MAX = 10;

/**
 * KST_HISTORY_REF_AMBIGUOUS: a ref names several accepted entries. It lists at most
 * `HISTORY_REF_MATCHES_MAX` of them, oldest first, by handle and title.
 */
export class HistoryRefAmbiguousError extends Error {
  readonly code = "KST_HISTORY_REF_AMBIGUOUS";
  readonly fault = "user";
  readonly repair;
  constructor(
    ref: string,
    matches: readonly {
      readonly sequence: number;
      readonly short: string;
      readonly title: string;
    }[],
    more: boolean,
  ) {
    super(
      `Revision ref ${JSON.stringify(ref)} matches ${more ? "more than " : ""}${matches.length} revisions: ` +
        `${matches.map((match) => `#${match.sequence} ${match.short} ${JSON.stringify(match.title)}`).join(", ")}. ` +
        `Send a longer prefix or "#N".`,
    );
    this.name = "HistoryRefAmbiguousError";
    this.repair = Object.freeze({
      id: "disambiguate-history-ref" as const,
      params: Object.freeze({ ref, matches: Object.freeze(matches.map((m) => Object.freeze(m))) }),
    });
  }
}

type Row = Record<string, string | number | null>;
/** What history reports beside a stored annotation, read from its entry and annotation row. */
interface ReportedEntryFacts {
  readonly sequence: number;
  readonly acceptedAt: number;
  readonly origin: RevisionOriginV1;
}
function entryFactsOf(row: Row): ReportedEntryFacts {
  if (typeof row.sequence !== "number" || typeof row.accepted_at !== "number")
    throw new Error("history annotation row is corrupt");
  return {
    sequence: row.sequence,
    acceptedAt: row.accepted_at,
    origin: parseRevisionOriginV1(row.origin),
  };
}
/** A milestone with its member count, as a milestone mutation's receipt keeps it. */
type StoredMilestoneSummary = ProjectMilestoneV1 & { readonly memberCount: number };
export interface HistoryAnnotationSnapshotV1 {
  readonly revision: 1;
  readonly rows: readonly {
    readonly sequence: number;
    readonly current: StoredRevisionAnnotationV1;
    readonly initial: StoredRevisionAnnotationV1;
    readonly fallbackTitle: string;
    readonly restoreOperationId: string | null;
    readonly invocation: SourceInvocationKeyV1 | null;
    readonly acceptedAt: number;
    readonly origin: RevisionOriginV1;
  }[];
  readonly milestones: readonly ProjectMilestoneV1[];
  readonly control: {
    readonly observationVersion: number;
    readonly defaultMilestoneId: string | null;
    readonly view: ProjectViewSelectionV1;
  };
  readonly receipts: readonly {
    readonly operationId: string;
    readonly inputJson: string;
    readonly resultJson: string;
  }[];
}
function parseJson<T>(value: unknown, parser: (value: unknown) => T): T {
  if (typeof value !== "string") throw new Error("history metadata row is corrupt");
  return parser(JSON.parse(value));
}
function transaction<T>(
  database: AcceptedHistoryConnection,
  fn: () => T,
  fault?: (point: "before-commit" | "after-commit") => void,
): T {
  database.exec("BEGIN IMMEDIATE");
  let committed = false;
  try {
    const value = fn();
    fault?.("before-commit");
    database.exec("COMMIT");
    committed = true;
    fault?.("after-commit");
    return value;
  } catch (error) {
    if (!committed) database.exec("ROLLBACK");
    throw error;
  }
}
function selectorKey(selector: AcceptedProjectRevisionSelectorV2): readonly [string, string] {
  const parsed = parseAcceptedProjectRevisionSelectorV2(selector);
  return [parsed.acceptedRevisionId, parsed.acceptedRecordId];
}
function sameSelector(
  left: AcceptedProjectRevisionSelectorV2,
  right: AcceptedProjectRevisionSelectorV2,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}
function limit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100)
    throw new HistoryMetadataError("invalid-input");
  return value;
}
function parsedMilestone(row: Row | undefined): ProjectMilestoneV1 | null {
  return row === undefined ? null : parseJson(row.milestone_json, parseProjectMilestoneV1);
}

/** A revision whose commit recorded an invocation key (`HistoryAnnotations.invocation`). */
export interface CommittedInvocation {
  readonly accepted: AcceptedProjectRevisionSelectorV2;
  /** Null for an opening. */
  readonly previous: AcceptedProjectRevisionSelectorV2 | null;
  readonly key: SourceInvocationKeyV1;
}

export class HistoryAnnotations {
  /** `connection` answers the store's open connection, which a settled indeterminate COMMIT replaces. */
  constructor(
    private readonly connection: () => AcceptedHistoryConnection,
    private readonly fault?: (point: "before-commit" | "after-commit") => void,
  ) {}

  private get database(): AcceptedHistoryConnection {
    return this.connection();
  }

  static initialize(database: AcceptedHistoryConnection): void {
    for (const statement of ANNOTATION_SCHEMA_STATEMENTS) database.exec(statement);
    database
      .prepare("INSERT INTO history_control VALUES (1, 0, NULL, ?)")
      .run(JSON.stringify({ mode: "latest", generation: 0 }));
  }

  private control(): {
    observationVersion: number;
    defaultMilestoneId: string | null;
    view: ProjectViewSelectionV1;
  } {
    const row = this.database
      .prepare(
        "SELECT observation_version, default_milestone_id, view_json FROM history_control WHERE singleton = 1",
      )
      .get() as Row | undefined;
    if (
      row === undefined ||
      typeof row.observation_version !== "number" ||
      (row.default_milestone_id !== null && typeof row.default_milestone_id !== "string")
    ) {
      throw new Error("history control row is corrupt");
    }
    return {
      observationVersion: row.observation_version,
      defaultMilestoneId: row.default_milestone_id,
      view: parseJson(row.view_json, parseProjectViewSelectionV1),
    };
  }

  observationVersion(): number {
    return this.control().observationVersion;
  }
  defaultMilestoneId(): string | null {
    return this.control().defaultMilestoneId;
  }
  viewSelection(): ProjectViewSelectionV1 {
    return this.control().view;
  }

  exportSnapshot(): HistoryAnnotationSnapshotV1 {
    const rows = (
      this.database
        .prepare(`SELECT a.sequence, a.annotation_json, i.annotation_json AS initial_json,
      a.fallback_title, a.restore_operation_id, a.invocation_json, a.accepted_at, a.origin
      FROM revision_annotations a
      JOIN revision_initial_annotations i ON i.accepted_revision_id = a.accepted_revision_id AND i.accepted_record_id = a.accepted_record_id
      ORDER BY a.sequence`)
        .all() as Row[]
    ).map((row) => ({
      sequence: row.sequence as number,
      current: parseJson(row.annotation_json, parseStoredRevisionAnnotationV1),
      initial: parseJson(row.initial_json, parseStoredRevisionAnnotationV1),
      fallbackTitle: row.fallback_title as string,
      restoreOperationId: row.restore_operation_id as string | null,
      invocation:
        row.invocation_json === null
          ? null
          : parseJson(row.invocation_json, parseSourceInvocationKeyV1),
      acceptedAt: row.accepted_at as number,
      origin: parseRevisionOriginV1(row.origin),
    }));
    const acceptedCount = (
      this.database.prepare("SELECT COUNT(*) AS count FROM accepted_entries").get() as Row
    ).count;
    if (rows.length !== acceptedCount)
      throw new Error("accepted annotation snapshot is incomplete");
    const milestones = (
      this.database
        .prepare("SELECT milestone_json FROM history_milestones ORDER BY id")
        .all() as Row[]
    ).map((row) => parseJson(row.milestone_json, parseProjectMilestoneV1));
    const receipts = (
      this.database
        .prepare(
          "SELECT operation_id, input_json, result_json FROM history_operation_receipts ORDER BY operation_id",
        )
        .all() as Row[]
    ).map((row) => ({
      operationId: row.operation_id as string,
      inputJson: row.input_json as string,
      resultJson: row.result_json as string,
    }));
    return { revision: 1, rows, milestones, control: this.control(), receipts };
  }

  /** Import only into the fresh detached store rebuilt from matching execution evidence. */
  importSnapshot(snapshot: HistoryAnnotationSnapshotV1): void {
    if (
      snapshot.revision !== 1 ||
      !Array.isArray(snapshot.rows) ||
      !Array.isArray(snapshot.milestones) ||
      !Array.isArray(snapshot.receipts)
    )
      throw new TypeError("invalid history annotation snapshot");
    transaction(this.database, () => {
      const accepted = this.database
        .prepare(
          "SELECT sequence, accepted_revision_id, accepted_record_id FROM accepted_entries ORDER BY sequence",
        )
        .all() as Row[];
      if (accepted.length !== snapshot.rows.length)
        throw new Error("history annotation snapshot length differs");
      const control = this.control();
      const existingMilestones = (
        this.database.prepare("SELECT COUNT(*) AS count FROM history_milestones").get() as Row
      ).count;
      const existingReceipts = (
        this.database
          .prepare("SELECT COUNT(*) AS count FROM history_operation_receipts")
          .get() as Row
      ).count;
      if (
        control.observationVersion !== accepted.length ||
        control.defaultMilestoneId !== null ||
        control.view.mode !== "latest" ||
        control.view.generation !== 0 ||
        existingMilestones !== 0 ||
        existingReceipts !== 0
      )
        throw new Error("history annotation import target is not fresh");
      for (const row of this.database
        .prepare(`SELECT a.annotation_json AS current_json, i.annotation_json AS initial_json
        FROM revision_annotations a JOIN revision_initial_annotations i
        ON i.accepted_revision_id = a.accepted_revision_id AND i.accepted_record_id = a.accepted_record_id`)
        .all() as Row[]) {
        const current = parseJson(row.current_json, parseStoredRevisionAnnotationV1);
        const initial = parseJson(row.initial_json, parseStoredRevisionAnnotationV1);
        if (current.version !== 0 || JSON.stringify(current) !== JSON.stringify(initial))
          throw new Error("history annotation import target contains edits");
      }
      for (let index = 0; index < accepted.length; index += 1) {
        const saved = accepted[index]!;
        const row = snapshot.rows[index]!;
        const current = parseStoredRevisionAnnotationV1(row.current);
        const initial = parseStoredRevisionAnnotationV1(row.initial);
        if (
          row.sequence !== saved.sequence ||
          initial.version !== 0 ||
          current.accepted.acceptedRevisionId !== saved.accepted_revision_id ||
          current.accepted.acceptedRecordId !== saved.accepted_record_id ||
          initial.accepted.acceptedRevisionId !== saved.accepted_revision_id ||
          initial.accepted.acceptedRecordId !== saved.accepted_record_id ||
          JSON.stringify(current.restoreProvenance) !== JSON.stringify(initial.restoreProvenance) ||
          typeof row.fallbackTitle !== "string" ||
          row.fallbackTitle.length === 0 ||
          row.restoreOperationId !== (initial.restoreProvenance?.operationId ?? null) ||
          !Number.isSafeInteger(row.acceptedAt) ||
          row.acceptedAt < 0 ||
          (parseRevisionOriginV1(row.origin) === "opening") !== (saved.sequence === 0)
        )
          throw new Error("history annotation snapshot identity differs");
        const invocation =
          row.invocation === null ? null : parseSourceInvocationKeyV1(row.invocation);
        this.database
          .prepare(`UPDATE revision_annotations SET annotation_json = ?, fallback_title = ?, restore_operation_id = ?,
          invocation_id = ?, invocation_json = ?, accepted_at = ?, origin = ?
          WHERE accepted_revision_id = ? AND accepted_record_id = ?`)
          .run(
            JSON.stringify(current),
            row.fallbackTitle,
            row.restoreOperationId,
            invocation?.invocationId ?? null,
            invocation === null ? null : JSON.stringify(invocation),
            row.acceptedAt,
            row.origin,
            saved.accepted_revision_id,
            saved.accepted_record_id,
          );
        this.database
          .prepare(`UPDATE revision_initial_annotations SET annotation_json = ?
          WHERE accepted_revision_id = ? AND accepted_record_id = ?`)
          .run(JSON.stringify(initial), saved.accepted_revision_id, saved.accepted_record_id);
      }
      for (const value of snapshot.milestones) {
        const milestone = parseProjectMilestoneV1(value);
        this.database
          .prepare("INSERT INTO history_milestones VALUES (?, ?)")
          .run(milestone.id, JSON.stringify(milestone));
      }
      for (const row of snapshot.rows) {
        if (row.current.milestoneId !== null) this.existingMilestone(row.current.milestoneId);
        if (row.initial.restoreProvenance !== null)
          this.existingAnnotation(row.initial.restoreProvenance.target);
      }
      const view = parseProjectViewSelectionV1(snapshot.control.view);
      if (
        !Number.isSafeInteger(snapshot.control.observationVersion) ||
        snapshot.control.observationVersion < 0
      )
        throw new TypeError("invalid history observation version");
      if (snapshot.control.defaultMilestoneId !== null) {
        const milestone = this.existingMilestone(snapshot.control.defaultMilestoneId);
        if (milestone.status !== "open") throw new HistoryMetadataError("completed-milestone");
      }
      if (view.mode === "historical") this.existingAnnotation(view.target);
      for (const value of snapshot.milestones) {
        if (value.returnTarget !== null) this.existingAnnotation(value.returnTarget);
      }
      for (const value of snapshot.receipts) {
        if (
          typeof value.operationId !== "string" ||
          !value.operationId ||
          typeof value.inputJson !== "string" ||
          typeof value.resultJson !== "string"
        )
          throw new TypeError("invalid history operation receipt");
        JSON.parse(value.inputJson);
        JSON.parse(value.resultJson);
        this.database
          .prepare("INSERT INTO history_operation_receipts VALUES (?, ?, ?)")
          .run(value.operationId, value.inputJson, value.resultJson);
      }
      this.database
        .prepare(
          "UPDATE history_control SET observation_version = ?, default_milestone_id = ?, view_json = ? WHERE singleton = 1",
        )
        .run(
          snapshot.control.observationVersion,
          snapshot.control.defaultMilestoneId,
          JSON.stringify(view),
        );
    });
  }

  annotation(selector: AcceptedProjectRevisionSelectorV2): RevisionAnnotationV1 | null {
    const found = this.storedAnnotation(selector);
    return found === null ? null : this.reported(found.annotation, found.facts);
  }

  /** The stored annotation and its entry's facts; an edit writes the stored form back. */
  private storedAnnotation(selector: AcceptedProjectRevisionSelectorV2): {
    readonly annotation: StoredRevisionAnnotationV1;
    readonly facts: ReportedEntryFacts;
  } | null {
    const [revisionId, recordId] = selectorKey(selector);
    const row = this.database
      .prepare(
        "SELECT sequence, annotation_json, accepted_at, origin FROM revision_annotations WHERE accepted_revision_id = ? AND accepted_record_id = ?",
      )
      .get(revisionId, recordId) as Row | undefined;
    if (row === undefined) {
      const accepted = this.database
        .prepare(
          "SELECT 1 FROM accepted_entries WHERE accepted_revision_id = ? AND accepted_record_id = ?",
        )
        .get(revisionId, recordId);
      if (accepted !== undefined) throw new Error("accepted revision annotation is absent");
      return null;
    }
    return {
      annotation: parseJson(row.annotation_json, parseStoredRevisionAnnotationV1),
      facts: entryFactsOf(row),
    };
  }

  /** The reported facts of `selector`, which names an accepted revision. */
  private factsOf(selector: AcceptedProjectRevisionSelectorV2): ReportedEntryFacts {
    const row = this.database
      .prepare(
        "SELECT sequence, accepted_at, origin FROM revision_annotations WHERE accepted_revision_id = ? AND accepted_record_id = ?",
      )
      .get(selector.acceptedRevisionId, selector.acceptedRecordId) as Row | undefined;
    if (row === undefined) throw new Error("history names a revision absent from accepted entries");
    return entryFactsOf(row);
  }

  /**
   * The one accepted revision `ref` names: `#N` by sequence, a hex prefix by a range of the
   * revision id index. None refuses `missing-revision`; several refuse KST_HISTORY_REF_AMBIGUOUS,
   * each match shown at `shortLength`. A malformed ref throws `TypeError`.
   */
  resolveRef(ref: string, shortLength: number): AcceptedProjectRevisionSelectorV2 {
    const parsed = parseRevisionRefV1(ref);
    const rows = (
      parsed.kind === "sequence"
        ? this.database
            .prepare(
              "SELECT sequence, accepted_revision_id, accepted_record_id FROM accepted_entries WHERE sequence = ?",
            )
            .all(parsed.sequence)
        : this.database
            .prepare(
              `SELECT sequence, accepted_revision_id, accepted_record_id FROM accepted_entries
              WHERE accepted_revision_id >= ? AND accepted_revision_id < ? ORDER BY sequence LIMIT ?`,
            )
            .all(...revisionIdPrefixRange(parsed.prefix), HISTORY_REF_MATCHES_MAX + 1)
    ) as Row[];
    const [first] = rows;
    if (first === undefined)
      throw new HistoryMetadataError(
        "missing-revision",
        `Revision ref ${JSON.stringify(ref)} names no accepted revision.`,
      );
    if (rows.length === 1)
      return parseAcceptedProjectRevisionSelectorV2({
        acceptedRevisionId: first.accepted_revision_id,
        acceptedRecordId: first.accepted_record_id,
      });
    const matches = rows.slice(0, HISTORY_REF_MATCHES_MAX).map((row) => {
      const selector = parseAcceptedProjectRevisionSelectorV2({
        acceptedRevisionId: row.accepted_revision_id,
        acceptedRecordId: row.accepted_record_id,
      });
      return {
        sequence: row.sequence as number,
        short: shortRevisionId(selector.acceptedRevisionId, shortLength),
        title: this.storedAnnotation(selector)!.annotation.title,
      };
    });
    throw new HistoryRefAmbiguousError(ref, matches, rows.length > HISTORY_REF_MATCHES_MAX);
  }

  /** The accepted entry sequence of `selector`, which names an accepted revision. */
  private sequenceOf(selector: AcceptedProjectRevisionSelectorV2): number {
    const row = this.database
      .prepare(
        "SELECT sequence FROM accepted_entries WHERE accepted_revision_id = ? AND accepted_record_id = ?",
      )
      .get(selector.acceptedRevisionId, selector.acceptedRecordId) as Row | undefined;
    if (row === undefined || typeof row.sequence !== "number")
      throw new Error("history names a revision absent from accepted entries");
    return row.sequence;
  }

  /**
   * A stored annotation as history reports it: its entry's sequence, acceptance time and origin,
   * and its restore target's sequence.
   */
  reported(
    annotation: StoredRevisionAnnotationV1,
    facts: ReportedEntryFacts,
  ): RevisionAnnotationV1 {
    const provenance = annotation.restoreProvenance;
    return Object.freeze({
      ...annotation,
      sequence: facts.sequence,
      acceptedAt: facts.acceptedAt,
      origin: facts.origin,
      restoreProvenance:
        provenance === null
          ? null
          : Object.freeze({ ...provenance, targetSequence: this.sequenceOf(provenance.target) }),
    });
  }

  /** A milestone as history reports it: with its return target's sequence. */
  private reportedMilestone(milestone: StoredMilestoneSummary): ProjectMilestoneSummaryV1 {
    return {
      ...milestone,
      returnTargetSequence:
        milestone.returnTarget === null ? null : this.sequenceOf(milestone.returnTarget),
    };
  }

  /**
   * A mutation result as history reports it. Receipts keep the stored values, and a replay
   * reports them the same way.
   */
  private reportedResult(
    kind: HistoryMutationV1["kind"],
    result: HistoryMutationResultV1<unknown>,
  ): HistoryMutationResultV1<unknown> {
    const value = result.value as Record<string, unknown>;
    switch (kind) {
      case "annotate-revision": {
        const stored = value as unknown as StoredRevisionAnnotationV1;
        return { ...result, value: this.reported(stored, this.factsOf(stored.accepted)) };
      }
      case "settle-restore": {
        const stored = value.revisionAnnotation as StoredRevisionAnnotationV1 | undefined;
        return {
          ...result,
          value: {
            ...value,
            targetSequence: this.sequenceOf(value.target as AcceptedProjectRevisionSelectorV2),
            acceptedSequence: this.sequenceOf(value.accepted as AcceptedProjectRevisionSelectorV2),
            ...(stored === undefined
              ? {}
              : { revisionAnnotation: this.reported(stored, this.factsOf(stored.accepted)) }),
          },
        };
      }
      case "create-milestone":
      case "edit-milestone":
      case "complete-milestone":
      case "reopen-milestone":
        return {
          ...result,
          value: this.reportedMilestone(value as unknown as StoredMilestoneSummary),
        };
      default:
        return result;
    }
  }

  initialAnnotation(selector: AcceptedProjectRevisionSelectorV2): RevisionAnnotationV1 | null {
    const [revisionId, recordId] = selectorKey(selector);
    const row = this.database
      .prepare(
        "SELECT annotation_json FROM revision_initial_annotations WHERE accepted_revision_id = ? AND accepted_record_id = ?",
      )
      .get(revisionId, recordId) as Row | undefined;
    if (row === undefined) {
      const accepted = this.database
        .prepare(
          "SELECT 1 FROM accepted_entries WHERE accepted_revision_id = ? AND accepted_record_id = ?",
        )
        .get(revisionId, recordId);
      if (accepted !== undefined) throw new Error("initial accepted revision annotation is absent");
      return null;
    }
    return this.reported(
      parseJson(row.annotation_json, parseStoredRevisionAnnotationV1),
      this.factsOf(selector),
    );
  }

  restoreAcceptance(operationId: string): RevisionAnnotationV1 | null {
    const found = this.storedRestoreAcceptance(operationId);
    return found === null ? null : this.reported(found.annotation, found.facts);
  }

  private storedRestoreAcceptance(operationId: string): {
    readonly annotation: StoredRevisionAnnotationV1;
    readonly facts: ReportedEntryFacts;
  } | null {
    const row = this.database
      .prepare(`SELECT a.sequence, a.accepted_at, a.origin, i.annotation_json FROM revision_annotations a
      JOIN revision_initial_annotations i ON i.accepted_revision_id = a.accepted_revision_id AND i.accepted_record_id = a.accepted_record_id
      WHERE a.restore_operation_id = ?`)
      .get(operationId) as Row | undefined;
    return row === undefined
      ? null
      : {
          annotation: parseJson(row.annotation_json, parseStoredRevisionAnnotationV1),
          facts: entryFactsOf(row),
        };
  }

  /**
   * The revision whose commit recorded `invocationId`, its predecessor (null for an opening) and
   * the key, or null.
   */
  invocation(invocationId: string): CommittedInvocation | null {
    const found = this.invocationRow("a.invocation_id = ?", [invocationId]);
    if (found !== null && found.key.invocationId !== invocationId)
      throw new Error("history invocation row is corrupt");
    return found;
  }

  /** `invocation` by the revision: null when its commit recorded no key. */
  invocationAt(selector: AcceptedProjectRevisionSelectorV2): CommittedInvocation | null {
    return this.invocationRow(
      "a.accepted_revision_id = ? AND a.accepted_record_id = ? AND a.invocation_id IS NOT NULL",
      selectorKey(selector),
    );
  }

  private invocationRow(where: string, values: readonly string[]): CommittedInvocation | null {
    const row = this.database
      .prepare(`SELECT a.accepted_revision_id, a.accepted_record_id, a.invocation_json,
      p.accepted_revision_id AS previous_revision_id, p.accepted_record_id AS previous_record_id
      FROM revision_annotations a LEFT JOIN accepted_entries p ON p.sequence =
        (SELECT MAX(sequence) FROM accepted_entries WHERE sequence < a.sequence)
      WHERE ${where}`)
      .get(...values) as Row | undefined;
    if (row === undefined) return null;
    const key = parseJson(row.invocation_json, parseSourceInvocationKeyV1);
    return {
      accepted: parseAcceptedProjectRevisionSelectorV2({
        acceptedRevisionId: row.accepted_revision_id,
        acceptedRecordId: row.accepted_record_id,
      }),
      previous:
        row.previous_revision_id === null
          ? null
          : parseAcceptedProjectRevisionSelectorV2({
              acceptedRevisionId: row.previous_revision_id,
              acceptedRecordId: row.previous_record_id,
            }),
      key,
    };
  }

  operationReceipt(operationId: string): HistoryMutationResultV1<unknown> | null {
    const row = this.database
      .prepare(
        "SELECT input_json, result_json FROM history_operation_receipts WHERE operation_id = ?",
      )
      .get(operationId) as Row | undefined;
    return row === undefined
      ? null
      : this.reportedResult(
          (JSON.parse(row.input_json as string) as HistoryMutationV1).kind,
          JSON.parse(row.result_json as string) as HistoryMutationResultV1<unknown>,
        );
  }

  /** A settled replay is read-only. */
  replay(
    operationId: string,
    operation: HistoryMutationV1,
  ): HistoryMutationResultV1<unknown> | null {
    const row = this.database
      .prepare(
        "SELECT input_json, result_json FROM history_operation_receipts WHERE operation_id = ?",
      )
      .get(operationId) as Row | undefined;
    if (row === undefined) return null;
    if (row.input_json !== JSON.stringify(operation))
      throw new HistoryMetadataError("receipt-conflict");
    return this.reportedResult(
      operation.kind,
      JSON.parse(row.result_json as string) as HistoryMutationResultV1<unknown>,
    );
  }

  milestone(id: string): ProjectMilestoneSummaryV1 | null {
    const milestone = this.storedMilestoneSummary(id);
    return milestone === null ? null : this.reportedMilestone(milestone);
  }

  /** The stored milestone with its member count: the value a milestone receipt keeps. */
  private storedMilestoneSummary(id: string): StoredMilestoneSummary | null {
    const row = this.database
      .prepare("SELECT milestone_json FROM history_milestones WHERE id = ?")
      .get(id) as Row | undefined;
    const milestone = parsedMilestone(row);
    if (milestone === null) return null;
    const count = this.database
      .prepare(
        "SELECT count(*) AS count FROM revision_annotations WHERE json_extract(annotation_json, '$.milestoneId') = ?",
      )
      .get(id) as Row;
    return { ...milestone, memberCount: count.count as number };
  }

  milestoneMembersPage(input: {
    readonly milestoneId: string;
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly afterSequence: number };
  }): MilestoneMemberHistoryPageV1 {
    const version = this.observationVersion();
    if (input.cursor !== undefined && input.cursor.observationVersion !== version)
      throw new HistoryMetadataError("stale-observation");
    this.existingMilestone(input.milestoneId);
    const rows = this.database
      .prepare(`SELECT sequence, accepted_revision_id, accepted_record_id FROM revision_annotations
      WHERE json_extract(annotation_json, '$.milestoneId') = ? AND sequence > ? ORDER BY sequence LIMIT ?`)
      .all(input.milestoneId, input.cursor?.afterSequence ?? -1, limit(input.limit) + 1) as Row[];
    const entries = rows.slice(0, input.limit).map((row) => ({
      sequence: row.sequence as number,
      selector: parseAcceptedProjectRevisionSelectorV2({
        acceptedRevisionId: row.accepted_revision_id,
        acceptedRecordId: row.accepted_record_id,
      }),
    }));
    return {
      observationVersion: version,
      milestoneId: input.milestoneId,
      entries,
      nextCursor:
        rows.length > input.limit
          ? { observationVersion: version, afterSequence: entries.at(-1)!.sequence }
          : null,
    };
  }

  historyPage(input: {
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly beforeSequence: number };
  }): RevisionHistoryPageV1 {
    const version = this.observationVersion();
    if (input.cursor !== undefined && input.cursor.observationVersion !== version)
      throw new HistoryMetadataError("stale-observation");
    const rows = this.database
      .prepare(`SELECT e.sequence, a.annotation_json, a.accepted_at, a.origin FROM accepted_entries e
      LEFT JOIN revision_annotations a ON a.sequence = e.sequence
      WHERE e.sequence < ? ORDER BY e.sequence DESC LIMIT ?`)
      .all(
        input.cursor?.beforeSequence ?? Number.MAX_SAFE_INTEGER,
        limit(input.limit) + 1,
      ) as Row[];
    const entries: { sequence: number; annotation: RevisionAnnotationV1 }[] = [];
    let bytes = 0;
    for (const row of rows.slice(0, input.limit)) {
      const facts = entryFactsOf(row);
      const entry = {
        sequence: facts.sequence,
        annotation: this.reported(
          parseJson(row.annotation_json, parseStoredRevisionAnnotationV1),
          facts,
        ),
      };
      const size = Buffer.byteLength(JSON.stringify(entry));
      if (bytes + size > 49152) {
        if (entries.length === 0) throw new HistoryMetadataError("invalid-input");
        break;
      }
      entries.push(entry);
      bytes += size;
    }
    return {
      observationVersion: version,
      order: "newest-first",
      entries,
      nextCursor:
        rows.length > entries.length
          ? { observationVersion: version, beforeSequence: entries.at(-1)!.sequence }
          : null,
    };
  }

  milestonePage(input: {
    readonly limit: number;
    readonly cursor?: string;
  }): MilestoneHistoryPageV1 {
    const control = this.control();
    let cursor: { readonly observationVersion: number; readonly afterId: string } | undefined;
    if (input.cursor !== undefined) {
      try {
        cursor = JSON.parse(input.cursor);
      } catch {
        throw new HistoryMetadataError("invalid-input");
      }
      if (typeof cursor?.afterId !== "string" || !Number.isSafeInteger(cursor.observationVersion))
        throw new HistoryMetadataError("invalid-input");
      if (cursor.observationVersion !== control.observationVersion)
        throw new HistoryMetadataError("stale-observation");
    }
    const rows = this.database
      .prepare("SELECT id FROM history_milestones WHERE id > ? ORDER BY id LIMIT ?")
      .all(cursor?.afterId ?? "", limit(input.limit) + 1) as Row[];
    const entries: ProjectMilestoneSummaryV1[] = [];
    let bytes = 0;
    for (const row of rows.slice(0, input.limit)) {
      const entry = this.milestone(row.id as string)!;
      const size = Buffer.byteLength(JSON.stringify(entry));
      if (bytes + size > 49152) {
        if (entries.length === 0) throw new HistoryMetadataError("invalid-input");
        break;
      }
      entries.push(entry);
      bytes += size;
    }
    return {
      observationVersion: control.observationVersion,
      entries,
      nextCursor:
        rows.length > entries.length
          ? JSON.stringify({
              observationVersion: control.observationVersion,
              afterId: entries.at(-1)!.id,
            })
          : null,
      defaultMilestoneId: control.defaultMilestoneId,
    };
  }

  /**
   * Called inside the accepted-entry transaction after that row is inserted. The acceptance time
   * is read here, so it is the transaction's: a rolled-back acceptance records none.
   */
  insertAccepted(
    sequence: number,
    selector: AcceptedProjectRevisionSelectorV2,
    metadata: ResolvedRevisionMetadataV1,
    provenance: RestoreProvenanceV1 | null,
    origin: RevisionOriginV1,
    fallbackTitle = metadata.title,
    invocation: SourceInvocationKeyV1 | null = null,
  ): number {
    const accepted = parseAcceptedProjectRevisionSelectorV2(selector);
    if ((parseRevisionOriginV1(origin) === "opening") !== (sequence === 0))
      throw new TypeError("only the opening revision has origin opening");
    const key = invocation === null ? null : parseSourceInvocationKeyV1(invocation);
    const restoreProvenance = provenance === null ? null : parseRestoreProvenanceV1(provenance);
    if (metadata.milestoneId !== null) {
      const milestone = this.existingMilestone(metadata.milestoneId);
      if (milestone.status !== "open") throw new HistoryMetadataError("completed-milestone");
    }
    if (restoreProvenance !== null && this.storedAnnotation(restoreProvenance.target) === null)
      throw new HistoryMetadataError("missing-target");
    if (restoreProvenance?.operationId !== undefined) {
      const row = this.database
        .prepare(
          "SELECT input_json, result_json FROM history_operation_receipts WHERE operation_id = ?",
        )
        .get(restoreProvenance.operationId) as Row | undefined;
      if (
        row === undefined ||
        (JSON.parse(row.input_json as string) as HistoryMutationV1).kind !== "bind-restore"
      )
        throw new HistoryMetadataError("receipt-conflict");
      const bound = (
        JSON.parse(row.result_json as string) as HistoryMutationResultV1<BoundRestoreV1>
      ).value;
      if (!sameSelector(bound.target, restoreProvenance.target))
        throw new HistoryMetadataError("receipt-conflict");
    }
    const annotation = parseStoredRevisionAnnotationV1({
      revision: 1,
      accepted,
      ...metadata,
      version: 0,
      restoreProvenance,
    });
    const acceptedAt = Date.now();
    this.database
      .prepare("INSERT INTO revision_annotations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        accepted.acceptedRevisionId,
        accepted.acceptedRecordId,
        sequence,
        JSON.stringify(annotation),
        fallbackTitle,
        restoreProvenance?.operationId ?? null,
        key?.invocationId ?? null,
        key === null ? null : JSON.stringify(key),
        acceptedAt,
        origin,
      );
    this.database
      .prepare("INSERT INTO revision_initial_annotations VALUES (?, ?, ?)")
      .run(accepted.acceptedRevisionId, accepted.acceptedRecordId, JSON.stringify(annotation));
    this.database
      .prepare(
        "UPDATE history_control SET observation_version = observation_version + 1 WHERE singleton = 1",
      )
      .run();
    return acceptedAt;
  }

  /** One durable metadata transaction. The receipt replays the exact prior result. */
  mutate(operationId: string, operation: HistoryMutationV1): HistoryMutationResultV1<unknown> {
    if (typeof operationId !== "string" || operationId.length < 1 || operationId.length > 256)
      throw new HistoryMetadataError("invalid-input");
    const inputJson = JSON.stringify(operation);
    return transaction(
      this.database,
      () => {
        const receipt = this.database
          .prepare(
            "SELECT input_json, result_json FROM history_operation_receipts WHERE operation_id = ?",
          )
          .get(operationId) as Row | undefined;
        if (receipt !== undefined) {
          if (receipt.input_json !== inputJson) throw new HistoryMetadataError("receipt-conflict");
          return this.reportedResult(
            operation.kind,
            JSON.parse(receipt.result_json as string) as HistoryMutationResultV1<unknown>,
          );
        }
        const value = this.apply(operation, operationId);
        const control = this.control();
        this.database
          .prepare(
            "UPDATE history_control SET observation_version = observation_version + 1 WHERE singleton = 1",
          )
          .run();
        const result = { observationVersion: control.observationVersion + 1, changed: true, value };
        this.database
          .prepare("INSERT INTO history_operation_receipts VALUES (?, ?, ?)")
          .run(operationId, inputJson, JSON.stringify(result));
        return this.reportedResult(operation.kind, result);
      },
      this.fault,
    );
  }

  private existingMilestone(id: string, expectedVersion?: number): ProjectMilestoneV1 {
    const row = this.database
      .prepare("SELECT milestone_json FROM history_milestones WHERE id = ?")
      .get(id) as Row | undefined;
    const milestone = parsedMilestone(row);
    if (milestone === null) throw new HistoryMetadataError("missing-milestone");
    if (expectedVersion !== undefined && milestone.version !== expectedVersion)
      throw new HistoryMetadataError("stale-version");
    return milestone;
  }
  private existingAnnotation(
    selector: AcceptedProjectRevisionSelectorV2,
    expectedVersion?: number,
  ): StoredRevisionAnnotationV1 {
    const annotation = this.storedAnnotation(selector)?.annotation ?? null;
    if (annotation === null) throw new HistoryMetadataError("missing-revision");
    if (expectedVersion !== undefined && annotation.version !== expectedVersion)
      throw new HistoryMetadataError("stale-version");
    return annotation;
  }
  private updateMilestone(milestone: ProjectMilestoneV1): StoredMilestoneSummary {
    const parsed = parseProjectMilestoneV1(milestone);
    this.database
      .prepare("UPDATE history_milestones SET milestone_json = ? WHERE id = ?")
      .run(JSON.stringify(parsed), parsed.id);
    return this.storedMilestoneSummary(parsed.id)!;
  }
  private apply(operation: HistoryMutationV1, operationId: string): unknown {
    switch (operation.kind) {
      case "bind-restore": {
        const selection = this.viewSelection();
        const head = this.database
          .prepare(
            "SELECT e.accepted_revision_id, e.accepted_record_id FROM accepted_entries e JOIN store_meta m ON m.current_sequence = e.sequence WHERE m.singleton = 1",
          )
          .get() as Row | undefined;
        if (head === undefined) throw new HistoryMetadataError("missing-revision");
        const current = parseAcceptedProjectRevisionSelectorV2({
          acceptedRevisionId: head.accepted_revision_id,
          acceptedRecordId: head.accepted_record_id,
        });
        let target: AcceptedProjectRevisionSelectorV2;
        let provenance: RestoreProvenanceV1;
        if (operation.source.kind === "milestone") {
          const milestone = this.existingMilestone(operation.source.milestoneId);
          if (milestone.returnTarget === null) throw new HistoryMetadataError("missing-target");
          target = milestone.returnTarget;
          provenance = {
            kind: "milestone",
            operationId,
            milestoneId: milestone.id,
            milestoneTitle: milestone.title,
            target,
          };
        } else if (operation.source.kind === "view") {
          if (selection.mode !== "historical") throw new HistoryMetadataError("missing-target");
          target = selection.target;
          if (selection.origin.kind === "milestone") {
            provenance = {
              kind: "milestone",
              operationId,
              milestoneId: selection.origin.milestoneId,
              milestoneTitle: selection.origin.milestoneTitle,
              target,
            };
          } else {
            const annotation = this.existingAnnotation(target);
            provenance = { kind: "revision", operationId, targetTitle: annotation.title, target };
          }
        } else {
          target = parseAcceptedProjectRevisionSelectorV2(operation.source.selector);
          const annotation = this.existingAnnotation(target);
          provenance = { kind: "revision", operationId, targetTitle: annotation.title, target };
        }
        this.existingAnnotation(target);
        const patch = parseRevisionMetadataInputV1(operation.metadata ?? {});
        const milestoneId = patch.milestoneId ?? null;
        if (milestoneId !== null) {
          const milestone = this.existingMilestone(milestoneId);
          if (milestone.status !== "open") throw new HistoryMetadataError("completed-milestone");
        }
        const binding: BoundRestoreV1 = {
          selectionGeneration: selection.generation,
          current,
          target,
          provenance,
          metadata: {
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(patch.description === undefined ? {} : { description: patch.description }),
            milestoneId,
          },
        };
        return binding;
      }
      case "settle-restore": {
        const delivery = parseRestoreDeliveryObservationV1(operation.delivery);
        const receipt = this.database
          .prepare(
            "SELECT input_json, result_json FROM history_operation_receipts WHERE operation_id = ?",
          )
          .get(operation.restoreOperationId) as Row | undefined;
        if (receipt === undefined) throw new HistoryMetadataError("missing-target");
        const bindingInput = JSON.parse(receipt.input_json as string) as HistoryMutationV1;
        if (bindingInput.kind !== "bind-restore")
          throw new HistoryMetadataError("receipt-conflict");
        const binding = (
          JSON.parse(receipt.result_json as string) as HistoryMutationResultV1<BoundRestoreV1>
        ).value;
        const accepted = parseAcceptedProjectRevisionSelectorV2(operation.accepted);
        if (operation.outcome === "accepted") {
          const annotation =
            this.storedRestoreAcceptance(operation.restoreOperationId)?.annotation ?? null;
          if (annotation === null || !sameSelector(annotation.accepted, accepted))
            throw new HistoryMetadataError("missing-revision");
          return {
            outcome: operation.outcome,
            target: binding.target,
            accepted,
            revisionAnnotation: annotation,
            delivery,
          };
        } else {
          const head = this.database
            .prepare(
              "SELECT e.accepted_revision_id, e.accepted_record_id FROM accepted_entries e JOIN store_meta m ON m.current_sequence = e.sequence WHERE m.singleton = 1",
            )
            .get() as Row | undefined;
          if (head === undefined) throw new HistoryMetadataError("missing-revision");
          const current = parseAcceptedProjectRevisionSelectorV2({
            acceptedRevisionId: head.accepted_revision_id,
            acceptedRecordId: head.accepted_record_id,
          });
          if (!sameSelector(accepted, binding.current) || !sameSelector(current, binding.current))
            throw new HistoryMetadataError("stale-version");
        }
        return { outcome: operation.outcome, target: binding.target, accepted, delivery };
      }
      case "create-milestone": {
        const id = `ms1_${globalThis.crypto.randomUUID()}`;
        const milestone = parseProjectMilestoneV1({
          revision: 1,
          id,
          title: operation.title,
          description: operation.description ?? null,
          status: "open",
          returnTarget: null,
          version: 0,
        });
        this.database
          .prepare("INSERT INTO history_milestones VALUES (?, ?)")
          .run(id, JSON.stringify(milestone));
        return this.storedMilestoneSummary(id);
      }
      case "edit-milestone": {
        const old = this.existingMilestone(operation.milestoneId, operation.expectedVersion);
        return this.updateMilestone({
          ...old,
          title: operation.title ?? old.title,
          description:
            operation.description === undefined ? old.description : operation.description,
          version: old.version + 1,
        });
      }
      case "complete-milestone": {
        const old = this.existingMilestone(operation.milestoneId, operation.expectedVersion);
        let target = operation.target;
        if (target === undefined) {
          const row = this.database
            .prepare(
              "SELECT accepted_revision_id, accepted_record_id FROM revision_annotations WHERE json_extract(annotation_json, '$.milestoneId') = ? ORDER BY sequence DESC LIMIT 1",
            )
            .get(old.id) as Row | undefined;
          if (row === undefined) throw new HistoryMetadataError("missing-target");
          target = parseAcceptedProjectRevisionSelectorV2({
            acceptedRevisionId: row.accepted_revision_id,
            acceptedRecordId: row.accepted_record_id,
          });
        }
        this.existingAnnotation(target);
        this.database
          .prepare(
            "UPDATE history_control SET default_milestone_id = NULL WHERE default_milestone_id = ?",
          )
          .run(old.id);
        return this.updateMilestone({
          ...old,
          status: "completed",
          returnTarget: target,
          version: old.version + 1,
        });
      }
      case "reopen-milestone": {
        const old = this.existingMilestone(operation.milestoneId, operation.expectedVersion);
        return this.updateMilestone({ ...old, status: "open", version: old.version + 1 });
      }
      case "delete-milestone": {
        this.existingMilestone(operation.milestoneId, operation.expectedVersion);
        const members = this.database
          .prepare(
            "SELECT accepted_revision_id, accepted_record_id FROM revision_annotations WHERE json_extract(annotation_json, '$.milestoneId') = ? ORDER BY sequence",
          )
          .all(operation.milestoneId) as Row[];
        for (const member of members) {
          const selector = parseAcceptedProjectRevisionSelectorV2({
            acceptedRevisionId: member.accepted_revision_id,
            acceptedRecordId: member.accepted_record_id,
          });
          const old = this.existingAnnotation(selector);
          const next = parseStoredRevisionAnnotationV1({
            ...old,
            milestoneId: null,
            version: old.version + 1,
          });
          this.database
            .prepare(
              "UPDATE revision_annotations SET annotation_json = ? WHERE accepted_revision_id = ? AND accepted_record_id = ?",
            )
            .run(JSON.stringify(next), selector.acceptedRevisionId, selector.acceptedRecordId);
        }
        this.database
          .prepare(
            "UPDATE history_control SET default_milestone_id = NULL WHERE default_milestone_id = ?",
          )
          .run(operation.milestoneId);
        this.database
          .prepare("DELETE FROM history_milestones WHERE id = ?")
          .run(operation.milestoneId);
        return { deletedMilestoneId: operation.milestoneId, ungroupedCount: members.length };
      }
      case "set-default-milestone": {
        if (operation.milestoneId !== null) {
          const milestone = this.existingMilestone(operation.milestoneId);
          if (milestone.status !== "open") throw new HistoryMetadataError("completed-milestone");
        }
        this.database
          .prepare("UPDATE history_control SET default_milestone_id = ? WHERE singleton = 1")
          .run(operation.milestoneId);
        return { defaultMilestoneId: operation.milestoneId };
      }
      case "annotate-revision": {
        const old = this.existingAnnotation(operation.selector, operation.expectedVersion);
        const patch = parseRevisionMetadataInputV1(operation.metadata);
        if (patch.milestoneId !== undefined && patch.milestoneId !== null)
          this.existingMilestone(patch.milestoneId);
        const fallback = this.database
          .prepare(
            "SELECT fallback_title FROM revision_annotations WHERE accepted_revision_id = ? AND accepted_record_id = ?",
          )
          .get(old.accepted.acceptedRevisionId, old.accepted.acceptedRecordId) as Row | undefined;
        if (fallback === undefined || typeof fallback.fallback_title !== "string")
          throw new Error("history fallback title is corrupt");
        const title =
          patch.title === undefined
            ? old.title
            : patch.title === null
              ? fallback.fallback_title
              : patch.title;
        const next = parseStoredRevisionAnnotationV1({
          ...old,
          title,
          description: patch.description === undefined ? old.description : patch.description,
          milestoneId: patch.milestoneId === undefined ? old.milestoneId : patch.milestoneId,
          titleSource:
            patch.title === null
              ? "generated"
              : patch.title === undefined
                ? old.titleSource
                : "supplied",
          titleFormatVersion:
            patch.title === null ? 1 : patch.title === undefined ? old.titleFormatVersion : null,
          version: old.version + 1,
        });
        this.database
          .prepare(
            "UPDATE revision_annotations SET annotation_json = ? WHERE accepted_revision_id = ? AND accepted_record_id = ?",
          )
          .run(
            JSON.stringify(next),
            old.accepted.acceptedRevisionId,
            old.accepted.acceptedRecordId,
          );
        return next;
      }
      case "view-revision": {
        this.existingAnnotation(operation.selector);
        const next = nextProjectViewSelectionV1(this.viewSelection(), {
          mode: "historical",
          target: operation.selector,
          origin: { kind: "revision" },
        });
        this.database
          .prepare("UPDATE history_control SET view_json = ? WHERE singleton = 1")
          .run(JSON.stringify(next));
        return next;
      }
      case "view-milestone": {
        const milestone = this.existingMilestone(operation.milestoneId);
        if (milestone.returnTarget === null) throw new HistoryMetadataError("missing-target");
        const next = nextProjectViewSelectionV1(this.viewSelection(), {
          mode: "historical",
          target: milestone.returnTarget,
          origin: { kind: "milestone", milestoneId: milestone.id, milestoneTitle: milestone.title },
        });
        this.database
          .prepare("UPDATE history_control SET view_json = ? WHERE singleton = 1")
          .run(JSON.stringify(next));
        return next;
      }
      case "view-latest": {
        const next = nextProjectViewSelectionV1(this.viewSelection(), { mode: "latest" });
        this.database
          .prepare("UPDATE history_control SET view_json = ? WHERE singleton = 1")
          .run(JSON.stringify(next));
        return next;
      }
    }
  }
}
