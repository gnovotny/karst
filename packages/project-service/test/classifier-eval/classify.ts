// Scoring one replayed case: what the controller did (`ClassifierEvalObserved`), whether an acceptable
// outcome matches it, and otherwise which kind of miss it is.
//
// Classes, first match wins:
//
// 1. controller-fault: a KST_CLASSIFIER_CONTROLLER_FAILED refusal or a throw.
// 2. candidate-not-offered: every acceptable outcome is a build and none can be reached from what
//    the controller offered the classifier (construction pool, slot options, span pool, enumerated
//    expressions). Catalog or grammar work, not the classifier's judgment. When a question or refusal is also
//    acceptable, unreachable builds are dropped, the miss is judged against the rest, and the gap
//    is appended to the detail.
// 3. wrong-pick: a built or kept construction, or a slot value, conflicts with the closest target;
//    an extra construction; or a refusal naming the wrong part.
// 4. false-approval: the controller built and reported the request done although only a question
//    or a refusal is acceptable (an ambiguous or out-of-coverage request approved as covered).
// 5. dropped-requirement: built and done, nothing conflicts, but a requested construction or slot
//    value of the closest target is missing.
// 6. unnecessary-handoff-or-question: the controller stopped (refused, handed off or asked) where
//    that kind of stop is not acceptable and the target was offered.
import { assembleConjunction, type ConjunctionFactoring } from "@karst/nf-transform";
import type {
  SourceTargetTemplateFillRequestV1,
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateRefV1,
} from "@karst/authoring-surface/source-target-contract";

import type {
  ClassifierChildPlan,
  ClassifierConstruction,
  ClassifierConstructionPool,
} from "@karst/classifier/construction-pool";
import { askSlots, QuestionBook, type Asked } from "@karst/classifier/rounds";
import type { ClassifierSpanPool } from "@karst/classifier/spans";
import type { ClassifierTurnOutcome } from "@karst/classifier/turn";
import type { ClassifierEvalAcceptable, ClassifierEvalExpectedFill } from "./corpus.js";
import type { ClassifierEvalMutation } from "./fixture.js";

export const CLASSIFIER_EVAL_MISS_CLASSES = [
  "candidate-not-offered",
  "wrong-pick",
  "dropped-requirement",
  "false-approval",
  "unnecessary-handoff-or-question",
  "controller-fault",
] as const;
export type ClassifierEvalMissClass = (typeof CLASSIFIER_EVAL_MISS_CLASSES)[number];

type Fill = Pick<SourceTargetTemplateFillRequestV1, "template" | "fills">;

/** The controller's outcome, normalized for scoring. */
export type ClassifierEvalObserved =
  | {
      readonly kind: "built";
      readonly status: "done" | "dirty-draft" | "approval";
      readonly summary: string;
      readonly fills: readonly Fill[];
    }
  | {
      readonly kind: "asked";
      readonly summary: string;
      readonly label: string;
      readonly question: string;
    }
  | {
      readonly kind: "refused";
      readonly summary: string;
      readonly handoff: boolean;
      readonly code: string | null;
      readonly reason: string | null;
      readonly part: string | null;
      /** The covered part kept as a pending partial or written to the draft for Pi. */
      readonly fills: readonly Fill[];
    }
  | {
      readonly kind: "fault";
      readonly summary: string;
      readonly code: string | null;
      readonly reason: string | null;
    }
  /** The classifier itself was unavailable (KST_CLASSIFIER_UNAVAILABLE): the run is an error, not a miss. */
  | { readonly kind: "unavailable"; readonly summary: string; readonly reason: string | null };

type Params = Readonly<Record<string, unknown>>;
const paramsOf = (diagnostic: { readonly repair?: unknown }): Params =>
  (diagnostic.repair as { params?: Params } | undefined)?.params ?? {};
const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);
const fillsOf = (value: unknown): Fill[] => (Array.isArray(value) ? (value as Fill[]) : []);

/** Normalizes a controller outcome; `mutations` are the fill sets it sent to the source target. */
export function observeOutcome(
  outcome: ClassifierTurnOutcome,
  mutations: readonly ClassifierEvalMutation[],
): ClassifierEvalObserved {
  const summary = outcome.summary;
  const saved = mutations.filter((row) => !row.draftOnly).at(-1)?.fills ?? [];
  const drafted = mutations.filter((row) => row.draftOnly).at(-1)?.fills ?? [];
  const next = outcome.next;
  switch (next.kind) {
    case "superseded":
      // Only a generation run's reply supersedes its question; evaluation turns are chat turns.
      throw new Error("a chat turn's outcome is never superseded");
    case "done":
      return { kind: "built", status: "done", summary, fills: saved };
    case "handoff": {
      // The packet states the reason as the KST_CLASSIFIER_REQUEST_UNCOVERED message: `Classifier request uncovered (reason): "part"`.
      const match = /Classifier request uncovered \(([\w-]+)\)(?:: "((?:[^"\\]|\\.)*)")?/u.exec(
        next.prompt,
      );
      const undecided = /why the classifier stopped\): the classifier could not decide (.+)/u.exec(
        next.prompt,
      );
      return {
        kind: "refused",
        summary,
        handoff: true,
        code: match === null ? null : "KST_CLASSIFIER_REQUEST_UNCOVERED",
        reason: match?.[1] ?? (undecided === null ? null : "undecided"),
        part: match?.[2] ?? undecided?.[1] ?? null,
        fills: drafted,
      };
    }
    case "refused": {
      const { diagnostic } = next;
      const params = paramsOf(diagnostic);
      if (diagnostic.code === "KST_CLASSIFIER_UNAVAILABLE")
        return { kind: "unavailable", summary, reason: stringOrNull(params.reason) };
      if (diagnostic.code === "KST_CLASSIFIER_CONTROLLER_FAILED" || diagnostic.fault === "system") {
        return {
          kind: "fault",
          summary,
          code: diagnostic.code,
          reason: stringOrNull(params.reason),
        };
      }
      return {
        kind: "refused",
        summary,
        handoff: false,
        code: diagnostic.code,
        reason: stringOrNull(params.reason) ?? stringOrNull(params.slot),
        part: stringOrNull(params.part) ?? stringOrNull(params.question),
        fills: [],
      };
    }
    case "pending": {
      const state = (outcome.pending?.state ?? {}) as Record<string, unknown>;
      switch (state.kind) {
        case "tie":
        case "missing-slot":
          return {
            kind: "asked",
            summary,
            label: String(state.label),
            question: outcome.pending!.question,
          };
        case "partial": {
          const diagnostic = (state.diagnostic ?? {}) as { code?: string; repair?: unknown };
          const params = paramsOf(diagnostic);
          return {
            kind: "refused",
            summary,
            handoff: false,
            code: diagnostic.code ?? null,
            reason: stringOrNull(params.reason) ?? stringOrNull(params.slot),
            part: stringOrNull(params.part),
            fills: fillsOf(state.fills),
          };
        }
        case "dirty-draft":
          return {
            kind: "built",
            status: "dirty-draft",
            summary,
            fills: drafted.length > 0 ? drafted : saved,
          };
        case "approval":
          return { kind: "built", status: "approval", summary, fills: fillsOf(state.fills) };
        default:
          return {
            kind: "fault",
            summary,
            code: null,
            reason: `unknown pending state ${String(state.kind)}`,
          };
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Fill comparison

function templateEqual(left: SourceTargetTemplateRefV1, right: SourceTargetTemplateRefV1): boolean {
  if ("library" in left) return "library" in right && left.library === right.library;
  return (
    "project" in right &&
    left.project.path === right.project.path &&
    left.project.export === right.project.export
  );
}

function templateText(ref: SourceTargetTemplateRefV1): string {
  return "library" in ref ? ref.library : `${ref.project.path}#${ref.project.export}`;
}

/**
 * An expression compared as text: whitespace and parentheses removed, single-quoted strings as
 * double-quoted, and arrow parameters renamed by position. Equivalent expressions written in
 * another shape (operand order, `!(a === b)` for `a !== b`) do not match; a human relabels them.
 */
export function normalizeExpression(source: string): string {
  let text = source.replace(/'((?:[^'"\\]|\\.)*)'/gu, '"$1"').replace(/\s+/gu, "");
  const arrow = /^\(?((?:[A-Za-z_$][\w$]*)(?:,[A-Za-z_$][\w$]*)*)?\)?=>/u.exec(text);
  if (arrow !== null) {
    const params = (arrow[1] ?? "").split(",").filter((name) => name !== "");
    let body = text.slice(arrow[0].length);
    params.forEach((name, index) => {
      body = body.replace(
        new RegExp(`(?<![\\w$.])${name.replace(/\$/gu, "\\$")}(?![\\w$])`, "gu"),
        `$p${index}`,
      );
    });
    text = `(${params.map((_, index) => `$p${index}`).join(",")})=>${body}`;
  }
  return text.replace(/[()]/gu, "");
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );

/** Whether `actual` satisfies `expected`; a child template's unlisted slots are unconstrained. */
export function fillValueMatches(
  expected: SourceTargetTemplateFillValueV1,
  actual: SourceTargetTemplateFillValueV1 | undefined,
): boolean {
  if (actual === undefined || actual.kind !== expected.kind) return false;
  switch (expected.kind) {
    case "expression":
      return (
        normalizeExpression(expected.source) ===
        normalizeExpression((actual as typeof expected).source)
      );
    case "child-template": {
      const child = actual as typeof expected;
      return (
        templateEqual(expected.template, child.template) &&
        Object.entries(expected.fills).every(([slot, value]) =>
          fillValueMatches(value, child.fills[slot]),
        )
      );
    }
    case "child-list": {
      const list = actual as typeof expected;
      return (
        expected.items.length === list.items.length &&
        expected.items.every((child, index) =>
          fillValueMatches(
            { kind: "child-template", ...child },
            { kind: "child-template", ...list.items[index]! },
          ),
        )
      );
    }
    default:
      return canonical(expected) === canonical(actual);
  }
}

interface FillDiff {
  /** Requested constructions or slot values absent from the result. */
  readonly missing: string[];
  /** Constructions or slot values that differ, and extra constructions. */
  readonly conflicts: string[];
}

/** Pairs expected and actual fills (same template, most matching slots first) and lists the differences. */
function diffFills(
  expected: readonly ClassifierEvalExpectedFill[],
  actual: readonly Fill[],
): FillDiff {
  const missing: string[] = [];
  const conflicts: string[] = [];
  const free = new Set(actual.map((_, index) => index));
  const score = (want: ClassifierEvalExpectedFill, have: Fill): number =>
    Object.entries(want.fills).filter(([slot, value]) => fillValueMatches(value, have.fills[slot]))
      .length;
  for (const want of expected) {
    const candidates = [...free]
      .filter((index) => templateEqual(want.template, actual[index]!.template))
      .sort((left, right) => score(want, actual[right]!) - score(want, actual[left]!));
    const index = candidates[0];
    if (index === undefined) {
      missing.push(`construction ${templateText(want.template)}`);
      continue;
    }
    free.delete(index);
    const have = actual[index]!;
    for (const [slot, value] of Object.entries(want.fills)) {
      if (have.fills[slot] === undefined) missing.push(`${templateText(want.template)}.${slot}`);
      else if (!fillValueMatches(value, have.fills[slot])) {
        const actual = have.fills[slot];
        if (
          value.kind === "child-list" &&
          actual.kind === "child-list" &&
          actual.items.length < value.items.length &&
          fillValueMatches({ ...value, items: value.items.slice(0, actual.items.length) }, actual)
        ) {
          for (let at = actual.items.length; at < value.items.length; at += 1)
            missing.push(`${templateText(want.template)}.${slot}[${at}]`);
        } else conflicts.push(`${templateText(want.template)}.${slot}`);
      }
    }
  }
  for (const index of free)
    conflicts.push(`extra construction ${templateText(actual[index]!.template)}`);
  return { missing, conflicts };
}

// ---------------------------------------------------------------------------------------------
// What the controller offered

/** Whether a target is reachable from the offered candidates, and the first gap when not. */
export type ClassifierEvalOffered =
  | { readonly reachable: true; readonly unchecked: readonly string[] }
  | {
      readonly reachable: false;
      readonly gap: "catalog" | "grammar" | "span";
      readonly detail: string;
    };

/** A conjunction's selections are enumerated after pruning to the fields and literals the target mentions. */
const CONJUNCTION_ENUMERATION_CAP = 20_000;

function literalText(value: string | number): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function conjunctionOffers(factoring: ConjunctionFactoring, source: string): boolean | "unchecked" {
  const want = normalizeExpression(source);
  const choices = factoring.parts.map((part) =>
    part.options.flatMap((option, index) => {
      if (option.kind === "unconstrained") return [{ option: index }];
      if (!want.includes(part.subject)) return [];
      if (option.kind === "condition") return [{ option: index }];
      return factoring.literals[option.literal]
        .filter((value) => want.includes(literalText(value)))
        .map((literal) => ({ option: index, literal }));
    }),
  );
  if (choices.reduce((product, row) => product * row.length, 1) > CONJUNCTION_ENUMERATION_CAP)
    return "unchecked";
  const walk = (
    index: number,
    selection: { option: number; literal?: string | number }[],
  ): boolean => {
    if (index === choices.length) {
      const assembled = assembleConjunction(factoring, selection);
      return assembled.ok && normalizeExpression(assembled.value.source) === want;
    }
    return choices[index]!.some((choice) => walk(index + 1, [...selection, choice]));
  };
  return walk(0, []);
}

/** Every asked slot at one template level by fill key, including dependents of every option. */
function flatten(asked: readonly Asked[], into = new Map<string, Asked[]>()): Map<string, Asked[]> {
  for (const item of asked) {
    into.set(item.slot.slot, [...(into.get(item.slot.slot) ?? []), item]);
    if (item.kind === "choice")
      for (const dependents of item.dependents.values()) flatten(dependents, into);
  }
  return into;
}

type Gap = { readonly gap: "catalog" | "grammar" | "span"; readonly detail: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Match one condition per field against the controller's factored choices, without a Cartesian product. */
function whereOffers(
  item: Extract<Asked, { kind: "where" }>,
  value: SourceTargetTemplateFillValueV1,
  at: string,
): Gap | null {
  const gap: Gap = {
    gap: "grammar",
    detail: `${at}: ${canonical(value)} is not a filter over the offered conditions and request values`,
  };
  if (value.kind !== "literal" || !isRecord(value.value)) return gap;
  if (Object.keys(value.value).length === 0 && !item.slot.required) return gap;
  for (const [name, operators] of Object.entries(value.value)) {
    const field = item.questions.fields.find((row) => row.name === name);
    if (field?.detail === undefined || !isRecord(operators)) return gap;
    const operand = (row: typeof field.operand, wanted: unknown): boolean =>
      row?.choice !== undefined &&
      row.unavailable === undefined &&
      row.values.some((entry) => entry === wanted);
    const offered = field.conditions.some((condition) => {
      switch (condition.kind) {
        case "fixed":
          return canonical(operators) === canonical({ [condition.operator]: condition.value });
        case "literal":
          return (
            Object.keys(operators).length === 1 &&
            operand(field.operand, operators[condition.operator])
          );
        case "range":
          return (
            Object.keys(operators).length === 2 &&
            operand(field.operand, operators.greater_than_equal) &&
            operand(field.upper, operators.less_than_equal)
          );
        case "in": {
          if (!Array.isArray(operators.in) || operators.in.length === 0) return false;
          const selected = field.included
            .filter((row) => (operators.in as unknown[]).includes(row.value))
            .map((row) => row.value);
          return canonical(operators) === canonical({ in: selected });
        }
      }
    });
    if (!offered) return gap;
  }
  return null;
}

type OfferScope = {
  readonly construction: ClassifierConstruction;
  readonly spans: ClassifierSpanPool;
};

async function childOffers(
  child: ClassifierChildPlan,
  index: number,
  fills: Readonly<Record<string, SourceTargetTemplateFillValueV1>>,
  at: string,
  unchecked: string[],
  scope: OfferScope,
): Promise<Gap | null> {
  const plan = child.load === undefined ? child : await child.load(index);
  if (plan === undefined)
    return {
      gap: "catalog",
      detail: `${at}: child ${templateText(child.template)} is not offered at this position`,
    };
  const asked = askSlots(new QuestionBook(), scope.construction, plan.slots, scope.spans);
  return levelOffers(plan.fixed, asked, fills, at, unchecked, scope);
}

async function slotOffers(
  item: Asked,
  value: SourceTargetTemplateFillValueV1,
  at: string,
  unchecked: string[],
  scope: OfferScope,
): Promise<Gap | null> {
  switch (item.kind) {
    case "choice":
      return item.slot.options.some(
        (option) => option.fill !== undefined && fillValueMatches(value, option.fill),
      )
        ? null
        : { gap: "catalog", detail: `${at}: no offered option is ${canonical(value)}` };
    case "text":
      return value.kind === "literal" && (item.values as readonly unknown[]).includes(value.value)
        ? null
        : {
            gap: "span",
            detail: `${at}: ${canonical(value)} is not in the message's ${item.slot.literal === "string" ? "spans" : "numbers"}`,
          };
    case "expression":
      return value.kind === "expression" &&
        item.candidates.some((candidate) =>
          fillValueMatches(value, { kind: "expression", source: candidate.source }),
        )
        ? null
        : {
            gap: "grammar",
            detail: `${at}: ${canonical(value)} is not among ${item.candidates.length} enumerated expressions`,
          };
    case "conjunction": {
      if (value.kind !== "expression")
        return { gap: "grammar", detail: `${at}: expects an expression` };
      const offered = conjunctionOffers(item.factoring, value.source);
      if (offered === "unchecked") {
        unchecked.push(at);
        return null;
      }
      return offered
        ? null
        : {
            gap: "grammar",
            detail: `${at}: ${value.source} is not a factored conjunction over the offered conditions and literals`,
          };
    }
    case "uncovered":
      return {
        gap: "grammar",
        detail: `${at}: the slot is not offered (${item.code}: ${item.reason})`,
      };
    case "fixed":
      return fillValueMatches(value, item.slot.fill)
        ? null
        : {
            gap: "catalog",
            detail: `${at}: the only offered value is ${canonical(item.slot.fill)}`,
          };
    case "child": {
      if (value.kind !== "child-template")
        return { gap: "catalog", detail: `${at}: expects a child template` };
      const child = item.children.find((row) => templateEqual(row.plan.template, value.template));
      if (child === undefined)
        return {
          gap: "catalog",
          detail: `${at}: child ${templateText(value.template)} is not offered`,
        };
      return childOffers(child.plan, 0, value.fills, at, unchecked, scope);
    }
    case "where":
      return whereOffers(item, value, at);
    case "field-tones": {
      const gap: Gap = {
        gap: "catalog",
        detail: `${at}: expects schema field/value pairs with an offered tone`,
      };
      if (value.kind !== "literal" || !Array.isArray(value.value) || value.value.length === 0)
        return gap;
      const pairs = item.slot.fields.flatMap((field) =>
        field.values.map((value) => ({ key: field.name, value })),
      );
      let previous = -1;
      for (const row of value.value) {
        if (
          !isRecord(row) ||
          Object.keys(row).length !== 3 ||
          typeof row.tone !== "string" ||
          !item.slot.tones.includes(row.tone)
        )
          return gap;
        const index = pairs.findIndex((pair) => pair.key === row.key && pair.value === row.value);
        if (index <= previous) return gap;
        previous = index;
      }
      return null;
    }
    case "child-list": {
      if (value.kind !== "child-list")
        return { gap: "catalog", detail: `${at}: expects a child list` };
      if (value.items.length >= item.positions.length)
        return { gap: "catalog", detail: `${at}: the list leaves no offered end position` };
      for (const [index, wanted] of value.items.entries()) {
        const child = item.slot.children.find((row) =>
          templateEqual(row.template, wanted.template),
        );
        if (child === undefined)
          return {
            gap: "catalog",
            detail: `${at}[${index}]: child ${templateText(wanted.template)} is not offered`,
          };
        const gap = await childOffers(
          child,
          index,
          wanted.fills,
          `${at}[${index}]`,
          unchecked,
          scope,
        );
        if (gap !== null) return gap;
      }
      return null;
    }
    case "cases": {
      // Each case is checked as its own template is offered at that position.
      if (value.kind !== "child-list")
        return { gap: "catalog", detail: `${at}: expects a child list` };
      for (const [index, wanted] of value.items.entries()) {
        const kind = item.slot.kinds.find((row) =>
          templateEqual(row.plan.template, wanted.template),
        );
        if (kind === undefined)
          return {
            gap: "catalog",
            detail: `${at}[${index}]: case ${templateText(wanted.template)} is not offered`,
          };
        const gap = await childOffers(
          kind.plan,
          index,
          wanted.fills,
          `${at}[${index}]`,
          unchecked,
          scope,
        );
        if (gap !== null) return gap;
      }
      return null;
    }
    case "row-keys": {
      if (value.kind !== "literal")
        return { gap: "catalog", detail: `${at}: expects literal row keys` };
      const rows = item.object === undefined ? value.value : [value.value];
      if (!Array.isArray(rows) || rows.length === 0)
        return { gap: "catalog", detail: `${at}: no offered row keys` };
      let previous = -1;
      for (const row of rows) {
        if (!isRecord(row) || typeof row.key !== "string")
          return { gap: "catalog", detail: `${at}: expects a field key` };
        const fills = Object.fromEntries(
          Object.entries(row).map(([name, entry]) => [
            name === "key" ? item.slot.slot : name,
            { kind: "literal" as const, value: entry },
          ]),
        ) as Record<string, SourceTargetTemplateFillValueV1>;
        if (item.object !== undefined) {
          const gap = await levelOffers({}, [item.object], fills, at, unchecked, scope);
          if (gap !== null) return gap;
        } else {
          const index = item.fields.findIndex((field) => field.name === row.key);
          if (index <= previous)
            return {
              gap: "catalog",
              detail: `${at}: field ${row.key} is absent, repeated or out of offered order`,
            };
          previous = index;
          delete fills[item.slot.slot];
          const gap = await levelOffers(
            {},
            item.fields[index]!.details,
            fills,
            at,
            unchecked,
            scope,
          );
          if (gap !== null) return gap;
        }
      }
      return null;
    }
  }
}

async function levelOffers(
  fixed: Readonly<Record<string, SourceTargetTemplateFillValueV1>>,
  asked: readonly Asked[],
  fills: Readonly<Record<string, SourceTargetTemplateFillValueV1>>,
  at: string,
  unchecked: string[],
  scope: OfferScope,
): Promise<Gap | null> {
  const slots = flatten(asked);
  for (const [slot, value] of Object.entries(fills)) {
    if (Object.hasOwn(fixed, slot)) {
      if (!fillValueMatches(value, fixed[slot]))
        return { gap: "catalog", detail: `${at}.${slot}: fixed to ${canonical(fixed[slot])}` };
      continue;
    }
    const items = slots.get(slot);
    if (items === undefined)
      return { gap: "catalog", detail: `${at}.${slot}: the slot is not offered` };
    const gaps = await Promise.all(
      items.map((item) => slotOffers(item, value, `${at}.${slot}`, unchecked, scope)),
    );
    if (gaps.some((gap) => gap === null)) continue;
    return gaps[0]!;
  }
  return null;
}

/**
 * Whether every expected fill is reachable from the pool and the span pool of the message classifier read.
 * Uses the controller's own question construction (`askSlots`), so offered options, span literals
 * and enumerated expressions are exactly the ones the controller asks about.
 */
export async function offeredFor(
  target: readonly ClassifierEvalExpectedFill[],
  pool: ClassifierConstructionPool,
  spans: ClassifierSpanPool,
): Promise<ClassifierEvalOffered> {
  const unchecked: string[] = [];
  for (const want of target) {
    const at = templateText(want.template);
    const constructions = pool.constructions.filter((construction: ClassifierConstruction) =>
      templateEqual(construction.template, want.template),
    );
    if (constructions.length === 0)
      return {
        reachable: false,
        gap: "catalog",
        detail: `${at}: the template is not in the construction pool`,
      };
    let first: Gap | null = null;
    let found = false;
    for (const construction of constructions) {
      const asked = askSlots(new QuestionBook(), construction, construction.slots, spans);
      const gap = await levelOffers(construction.fixed, asked, want.fills, at, unchecked, {
        construction,
        spans,
      });
      if (gap === null) {
        found = true;
        break;
      }
      first ??= gap;
    }
    if (!found) return { reachable: false, ...first! };
  }
  return { reachable: true, unchecked };
}

// ---------------------------------------------------------------------------------------------
// Verdict

export type ClassifierEvalVerdict =
  | { readonly status: "pass"; readonly matched: number }
  | { readonly status: "miss"; readonly class: ClassifierEvalMissClass; readonly detail: string }
  | { readonly status: "error"; readonly detail: string };

function matches(acceptable: ClassifierEvalAcceptable, observed: ClassifierEvalObserved): boolean {
  switch (acceptable.kind) {
    case "build": {
      if (observed.kind !== "built") return false;
      const diff = diffFills(acceptable.fills, observed.fills);
      return diff.missing.length === 0 && diff.conflicts.length === 0;
    }
    case "ask":
      return (
        observed.kind === "asked" &&
        (acceptable.about === undefined || acceptable.about.includes(observed.label))
      );
    case "refuse":
      return (
        observed.kind === "refused" &&
        (acceptable.part === undefined ||
          (observed.part ?? "").toLowerCase().includes(acceptable.part.toLowerCase())) &&
        (acceptable.reasons === undefined ||
          (observed.reason !== null && acceptable.reasons.includes(observed.reason)))
      );
  }
}

/**
 * Scores an observed outcome. `offered(target)` answers reachability for one build target; it is
 * called only for misses with build targets.
 */
export async function classify(
  acceptable: readonly ClassifierEvalAcceptable[],
  observed: ClassifierEvalObserved,
  offered: (
    target: readonly ClassifierEvalExpectedFill[],
  ) => ClassifierEvalOffered | Promise<ClassifierEvalOffered>,
): Promise<ClassifierEvalVerdict> {
  if (observed.kind === "unavailable")
    return {
      status: "error",
      detail: `Classifier unavailable (${observed.reason ?? "unknown"}): ${observed.summary}`,
    };
  if (observed.kind === "fault") {
    return {
      status: "miss",
      class: "controller-fault",
      detail: `${observed.code ?? "no code"} ${observed.reason ?? "no reason"}: ${observed.summary}`,
    };
  }
  const matched = acceptable.findIndex((row) => matches(row, observed));
  if (matched >= 0) return { status: "pass", matched };

  const checked = await Promise.all(
    acceptable.map(async (row) => ({
      row,
      offered: row.kind === "build" ? await offered(row.fills) : undefined,
    })),
  );
  const gaps = checked.flatMap(({ offered: result }) =>
    result !== undefined && !result.reachable ? [`${result.gap}: ${result.detail}`] : [],
  );
  const unchecked = checked.flatMap(({ offered: result }) =>
    result?.reachable === true ? result.unchecked : [],
  );
  // candidate-not-offered only when nothing but builds is acceptable and none is reachable; otherwise
  // the unreachable builds are dropped and the miss is judged against the remaining outcomes.
  if (gaps.length > 0 && gaps.length === acceptable.length) {
    return { status: "miss", class: "candidate-not-offered", detail: gaps.join("; ") };
  }
  const notes = [
    ...gaps.map((gap) => `unreachable build dropped (${gap})`),
    ...(unchecked.length === 0
      ? []
      : [
          `reachability unchecked (conjunction over the enumeration cap): ${[...new Set(unchecked)].join(", ")}`,
        ]),
  ];
  const miss = (name: ClassifierEvalMissClass, detail: string): ClassifierEvalVerdict => ({
    status: "miss",
    class: name,
    detail: [detail, ...notes].join("; "),
  });
  const remaining = checked
    .filter(({ offered: result }) => result === undefined || result.reachable)
    .map(({ row }) => row);
  const targets = remaining.flatMap((row) => (row.kind === "build" ? [row.fills] : []));
  const closest = (fills: readonly Fill[]) =>
    targets
      .map((target) => diffFills(target, fills))
      .sort(
        (left, right) =>
          left.conflicts.length +
          left.missing.length -
          (right.conflicts.length + right.missing.length),
      )[0];

  if (observed.kind === "built") {
    if (targets.length === 0) {
      const state = {
        done: "reported done",
        "dirty-draft": "written to the working draft",
        approval: "awaiting save approval",
      }[observed.status];
      return miss(
        "false-approval",
        `built and ${state}; acceptable: ${remaining.map((row) => row.kind).join(", ")}`,
      );
    }
    const diff = closest(observed.fills)!;
    if (diff.conflicts.length > 0) return miss("wrong-pick", diff.conflicts.join("; "));
    return miss("dropped-requirement", diff.missing.join("; "));
  }
  if (observed.kind === "refused" && targets.length > 0 && observed.fills.length > 0) {
    const diff = closest(observed.fills)!;
    if (diff.conflicts.length > 0)
      return miss("wrong-pick", `kept part: ${diff.conflicts.join("; ")}`);
  }
  if (observed.kind === "refused" && remaining.some((row) => row.kind === "refuse")) {
    return miss(
      "wrong-pick",
      `refused naming ${observed.part === null ? "no part" : `"${observed.part}"`} (${observed.reason ?? "no reason"})`,
    );
  }
  if (observed.kind === "asked" && remaining.some((row) => row.kind === "ask"))
    return miss("wrong-pick", `asked about ${observed.label}`);
  return miss(
    "unnecessary-handoff-or-question",
    observed.kind === "asked"
      ? `asked about ${observed.label}`
      : `${observed.handoff ? "handed off" : "refused"} (${observed.reason ?? "no reason"}${observed.part === null ? "" : `: "${observed.part}"`})`,
  );
}
