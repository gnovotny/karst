// The classifier evaluation corpus: labelled requests with the basis a
// replay rebuilds and the outcomes a human accepts. One versioned JSON file; `ownClassifierEvalCorpus`
// refuses anything else, so a replay never scores a malformed label.
import {
  ownSourceTargetTemplateFillsV1,
  ownSourceTargetTemplatePlacementV1,
  ownSourceTargetTemplateRefV1,
  type SourceTargetTemplateFillsV1,
  type SourceTargetTemplatePlacementV1,
  type SourceTargetTemplateRefV1,
} from "@karst/authoring-surface/source-target-contract";

export const CLASSIFIER_EVAL_CORPUS_FORMAT = "karst-classifier-eval-corpus-v1" as const;

export type ClassifierEvalCategory =
  | "extracted"
  | "covered"
  | "out-of-coverage"
  | "ambiguous"
  | "missing-slot";
export const CLASSIFIER_EVAL_CATEGORIES: readonly ClassifierEvalCategory[] = [
  "extracted",
  "covered",
  "out-of-coverage",
  "ambiguous",
  "missing-slot",
];

export interface ClassifierEvalFile {
  readonly path: string;
  readonly source: string;
}

/**
 * What a replay rebuilds in an in-memory program store: the accepted project source the
 * program is admitted against (`app`: schema, project templates) and the program's modules at the
 * request's basis. `app: null` means the extraction could not recover it; such a case is skipped.
 */
export interface ClassifierEvalBasis {
  readonly programId: string;
  readonly app: readonly ClassifierEvalFile[] | null;
  /** The program's modules at the basis head; null for a fresh reservation (no saved head). */
  readonly program: readonly ClassifierEvalFile[] | null;
  /** Client packages the admission port reports as project dependencies. */
  readonly clientPackages: readonly string[];
  /** Provenance only: the original head and where each part was read. */
  readonly provenance?: { readonly head: string | null; readonly notes: readonly string[] };
}

/** A fill as the source-target vocabulary writes it; only the listed slots are compared. */
export interface ClassifierEvalExpectedFill {
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetTemplateFillsV1;
}

export type ClassifierEvalAcceptable =
  /** The request is built: exactly these constructions (unlisted slots are unconstrained). */
  | { readonly kind: "build"; readonly fills: readonly ClassifierEvalExpectedFill[] }
  /** A question for the user (tie or missing slot); `about` restricts the asked slot path. */
  | { readonly kind: "ask"; readonly about?: readonly string[] }
  /** Refused (`classifier-only`) or handed off (`classifier-then-agent`); `part` must occur in the named part. */
  | { readonly kind: "refuse"; readonly part?: string; readonly reasons?: readonly string[] };

export interface ClassifierEvalPiCall {
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetTemplateFillsV1;
  readonly placement: SourceTargetTemplatePlacementV1 | null;
  /** The source-target status, or `error` when the tool call failed without a result. */
  readonly status: string;
  readonly diagnostics: readonly string[];
}

type ClassifierEvalSource =
  | { readonly kind: "hand-written" }
  | {
      readonly kind: "pi-session";
      readonly session: string;
      /** The user message entry the case starts at. */
      readonly entryId: string;
      readonly calls: readonly ClassifierEvalPiCall[];
      /** Other source-mutating tools Pi called in the same turn (the basis then omits their effect). */
      readonly otherMutations: readonly string[];
      /**
       * Who wrote `acceptable`: `pi-fill` (extraction took Pi's saved fills; unreviewed), `human`
       * (an evaluator relabelled the case), or null (unlabelled).
       */
      readonly label: "pi-fill" | "human" | null;
      /** Why extraction left the case unlabelled. */
      readonly unlabelled?: string;
      /** Extraction notes about this turn (e.g. Classifier records left out of the conversation). */
      readonly notes: readonly string[];
    };

export interface ClassifierEvalCase {
  readonly id: string;
  readonly category: ClassifierEvalCategory;
  readonly request: string;
  readonly route: "classifier-only" | "classifier-then-agent";
  readonly mode: "chat" | "generation";
  /** Earlier user messages and Pi text, oldest first. */
  readonly conversation: readonly { readonly role: "user" | "assistant"; readonly text: string }[];
  /** A key of the corpus's `bases`. */
  readonly basis: string;
  /** Empty: unlabelled; the replay reports it without scoring. */
  readonly acceptable: readonly ClassifierEvalAcceptable[];
  readonly note?: string;
  readonly source: ClassifierEvalSource;
}

export interface ClassifierEvalCorpus {
  readonly format: typeof CLASSIFIER_EVAL_CORPUS_FORMAT;
  readonly bases: Readonly<Record<string, ClassifierEvalBasis>>;
  readonly cases: readonly ClassifierEvalCase[];
}

// ---------------------------------------------------------------------------------------------
// Validation

function fail(at: string, message: string): never {
  throw new TypeError(`${at}: ${message}`);
}
function object(value: unknown, at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail(at, "must be an object");
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, at: string, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(at, `unknown key ${key}`);
}
function string(value: unknown, at: string): string {
  if (typeof value !== "string") fail(at, "must be a string");
  return value;
}
function strings(value: unknown, at: string): string[] {
  if (!Array.isArray(value)) fail(at, "must be an array");
  return value.map((item, index) => string(item, `${at}[${index}]`));
}
function array(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) fail(at, "must be an array");
  return value;
}
function files(value: unknown, at: string): ClassifierEvalFile[] {
  return array(value, at).map((item, index) => {
    const row = object(item, `${at}[${index}]`);
    keys(row, `${at}[${index}]`, ["path", "source"]);
    return {
      path: string(row.path, `${at}[${index}].path`),
      source: string(row.source, `${at}[${index}].source`),
    };
  });
}
function oneOf<T extends string>(value: unknown, at: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T))
    fail(at, `must be one of ${allowed.join(", ")}`);
  return value as T;
}

function ownBasis(value: unknown, at: string): ClassifierEvalBasis {
  const row = object(value, at);
  keys(row, at, ["programId", "app", "program", "clientPackages", "provenance"]);
  let provenance: ClassifierEvalBasis["provenance"];
  if (row.provenance !== undefined) {
    const p = object(row.provenance, `${at}.provenance`);
    keys(p, `${at}.provenance`, ["head", "notes"]);
    provenance = {
      head: p.head === null ? null : string(p.head, `${at}.provenance.head`),
      notes: strings(p.notes, `${at}.provenance.notes`),
    };
  }
  return {
    programId: string(row.programId, `${at}.programId`),
    app: row.app === null ? null : files(row.app, `${at}.app`),
    program: row.program === null ? null : files(row.program, `${at}.program`),
    clientPackages: strings(row.clientPackages, `${at}.clientPackages`),
    ...(provenance === undefined ? {} : { provenance }),
  };
}

function ownExpected(value: unknown, at: string): ClassifierEvalExpectedFill {
  const row = object(value, at);
  keys(row, at, ["template", "fills"]);
  return {
    template: ownSourceTargetTemplateRefV1(row.template, `${at}.template`),
    fills: ownSourceTargetTemplateFillsV1(row.fills, `${at}.fills`),
  };
}

function ownAcceptable(value: unknown, at: string): ClassifierEvalAcceptable {
  const row = object(value, at);
  switch (row.kind) {
    case "build":
      keys(row, at, ["kind", "fills"]);
      if (array(row.fills, `${at}.fills`).length === 0)
        fail(`${at}.fills`, "must name at least one fill");
      return {
        kind: "build",
        fills: array(row.fills, `${at}.fills`).map((fill, index) =>
          ownExpected(fill, `${at}.fills[${index}]`),
        ),
      };
    case "ask":
      keys(row, at, ["kind", "about"]);
      return {
        kind: "ask",
        ...(row.about === undefined ? {} : { about: strings(row.about, `${at}.about`) }),
      };
    case "refuse":
      keys(row, at, ["kind", "part", "reasons"]);
      return {
        kind: "refuse",
        ...(row.part === undefined ? {} : { part: string(row.part, `${at}.part`) }),
        ...(row.reasons === undefined ? {} : { reasons: strings(row.reasons, `${at}.reasons`) }),
      };
    default:
      return fail(`${at}.kind`, "must be build, ask or refuse");
  }
}

function ownSource(value: unknown, at: string): ClassifierEvalSource {
  const row = object(value, at);
  if (row.kind === "hand-written") {
    keys(row, at, ["kind"]);
    return { kind: "hand-written" };
  }
  if (row.kind !== "pi-session") fail(`${at}.kind`, "must be hand-written or pi-session");
  keys(row, at, [
    "kind",
    "session",
    "entryId",
    "calls",
    "otherMutations",
    "label",
    "unlabelled",
    "notes",
  ]);
  return {
    kind: "pi-session",
    session: string(row.session, `${at}.session`),
    entryId: string(row.entryId, `${at}.entryId`),
    calls: array(row.calls, `${at}.calls`).map((item, index) => {
      const call = object(item, `${at}.calls[${index}]`);
      const where = `${at}.calls[${index}]`;
      keys(call, where, ["template", "fills", "placement", "status", "diagnostics"]);
      return {
        template: ownSourceTargetTemplateRefV1(call.template, `${where}.template`),
        fills: ownSourceTargetTemplateFillsV1(call.fills, `${where}.fills`),
        placement:
          call.placement === null
            ? null
            : ownSourceTargetTemplatePlacementV1(call.placement, `${where}.placement`),
        status: string(call.status, `${where}.status`),
        diagnostics: strings(call.diagnostics, `${where}.diagnostics`),
      };
    }),
    otherMutations: strings(row.otherMutations, `${at}.otherMutations`),
    label:
      row.label === null ? null : oneOf(row.label, `${at}.label`, ["pi-fill", "human"] as const),
    ...(row.unlabelled === undefined
      ? {}
      : { unlabelled: string(row.unlabelled, `${at}.unlabelled`) }),
    notes: strings(row.notes, `${at}.notes`),
  };
}

function ownCase(
  value: unknown,
  at: string,
  bases: Readonly<Record<string, ClassifierEvalBasis>>,
): ClassifierEvalCase {
  const row = object(value, at);
  keys(row, at, [
    "id",
    "category",
    "request",
    "route",
    "mode",
    "conversation",
    "basis",
    "acceptable",
    "note",
    "source",
  ]);
  const basis = string(row.basis, `${at}.basis`);
  if (!Object.hasOwn(bases, basis)) fail(`${at}.basis`, `names no basis ${basis}`);
  return {
    id: string(row.id, `${at}.id`),
    category: oneOf(row.category, `${at}.category`, CLASSIFIER_EVAL_CATEGORIES),
    request: string(row.request, `${at}.request`),
    route:
      row.route === undefined
        ? "classifier-only"
        : oneOf(row.route, `${at}.route`, ["classifier-only", "classifier-then-agent"] as const),
    mode:
      row.mode === undefined
        ? "chat"
        : oneOf(row.mode, `${at}.mode`, ["chat", "generation"] as const),
    conversation:
      row.conversation === undefined
        ? []
        : array(row.conversation, `${at}.conversation`).map((item, index) => {
            const entry = object(item, `${at}.conversation[${index}]`);
            keys(entry, `${at}.conversation[${index}]`, ["role", "text"]);
            return {
              role: oneOf(entry.role, `${at}.conversation[${index}].role`, [
                "user",
                "assistant",
              ] as const),
              text: string(entry.text, `${at}.conversation[${index}].text`),
            };
          }),
    basis,
    acceptable: array(row.acceptable, `${at}.acceptable`).map((item, index) =>
      ownAcceptable(item, `${at}.acceptable[${index}]`),
    ),
    ...(row.note === undefined ? {} : { note: string(row.note, `${at}.note`) }),
    source: ownSource(row.source, `${at}.source`),
  };
}

/** The corpus, or a TypeError naming the first malformed field. */
export function ownClassifierEvalCorpus(value: unknown): ClassifierEvalCorpus {
  const row = object(value, "corpus");
  keys(row, "corpus", ["format", "bases", "cases"]);
  if (row.format !== CLASSIFIER_EVAL_CORPUS_FORMAT)
    fail("corpus.format", `must be ${CLASSIFIER_EVAL_CORPUS_FORMAT}`);
  const bases: Record<string, ClassifierEvalBasis> = {};
  for (const [key, basis] of Object.entries(object(row.bases, "corpus.bases")))
    bases[key] = ownBasis(basis, `corpus.bases.${key}`);
  const cases = array(row.cases, "corpus.cases").map((item, index) =>
    ownCase(item, `corpus.cases[${index}]`, bases),
  );
  const ids = new Set<string>();
  for (const row of cases) {
    if (ids.has(row.id)) fail("corpus.cases", `duplicate id ${row.id}`);
    ids.add(row.id);
  }
  return { format: CLASSIFIER_EVAL_CORPUS_FORMAT, bases, cases };
}
