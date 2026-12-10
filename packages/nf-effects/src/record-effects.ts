import type {
  BindingRef,
  ExternalPartitionTarget,
  LinkedBinding,
  NfDiagnostic,
} from "@karst/nf-core";

import { unionSignatures } from "./callable.js";
import type {
  ExternalEffectSummary,
  LinkedDefinitionEffects,
  LinkedModuleEffectFacts,
  RecordEffectsResult,
  LinkedUnitEffectsInput,
  LinkedUnitEffectsResult,
  LinkedUnitEffectsV1,
  ProjectRecordEffectsInput,
  Signature,
} from "./model.js";

type ResolvedCallee =
  | { readonly kind: "definition"; readonly key: string }
  | { readonly kind: "external"; readonly signature: Signature };

type ProjectionNode = {
  readonly key: string;
  readonly modulePath: string;
  readonly localName?: string;
  readonly direct: Signature;
  readonly callees: ResolvedCallee[];
};

export interface RecordEffectsClaimOwnerV1 {
  readonly view: ProjectRecordEffectsInput["view"];
  readonly value: Extract<RecordEffectsResult, { readonly ok: true }>["value"];
  /** By module path: each unit's rows. `value` is their concatenation in path order. */
  readonly units: ReadonlyMap<string, LinkedUnitEffectsV1>;
}

const RECORD_EFFECT_CLAIM_OWNERS = new WeakMap<object, RecordEffectsClaimOwnerV1>();

function freezeClaimOwnerValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freezeClaimOwnerValue(child, seen);
  return Object.freeze(value);
}

/** Exact successful effect projection; structural result lookalikes have no owner slot. */
export function recordEffectsClaimOwnerV1(
  result: RecordEffectsResult,
): RecordEffectsClaimOwnerV1 | undefined {
  return result.ok ? RECORD_EFFECT_CLAIM_OWNERS.get(result) : undefined;
}

const UNIT_EFFECT_KEYS = new WeakMap<LinkedUnitEffectsV1, string>();

/**
 * Canonical text of one unit's effect rows, computed once per frozen value. Two units with the
 * same key have the same rows; a retained unit keeps its object, so most comparisons are identity.
 */
export function linkedUnitEffectsKeyV1(unit: LinkedUnitEffectsV1): string {
  let key = UNIT_EFFECT_KEYS.get(unit);
  if (key === undefined) {
    key = JSON.stringify([
      unit.modulePath,
      unit.definitions,
      unit.entries,
      unit.moduleInitialization,
      unit.exported,
      unit.reads,
    ]);
    UNIT_EFFECT_KEYS.set(unit, key);
  }
  return key;
}

/** Whether two units' effect rows are equal (absence equals only absence). */
export function sameLinkedUnitEffectsV1(
  left: LinkedUnitEffectsV1 | undefined,
  right: LinkedUnitEffectsV1 | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return linkedUnitEffectsKeyV1(left) === linkedUnitEffectsKeyV1(right);
}

function compareText(left: string, right: string): number {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index++) {
    const order = leftBytes[index]! - rightBytes[index]!;
    if (order !== 0) return order;
  }
  return leftBytes.length - rightBytes.length;
}

function compareRefs(left: BindingRef, right: BindingRef): number {
  return (
    compareText(left.modulePath, right.modulePath) || compareText(left.localName, right.localName)
  );
}

function bindingKey(ref: BindingRef): string {
  return JSON.stringify([ref.modulePath, ref.localName]);
}

function moduleInitKey(modulePath: string): string {
  return JSON.stringify([modulePath, "#module-init"]);
}

/**
 * A target is its partition (and, for an external image, that image):
 * An external target is identified by path, export, binding kind and call ABI.
 */
function exactTargetKey(target: ExternalPartitionTarget): string {
  return target.kind === "same-image"
    ? JSON.stringify([target.kind, target.partitionId])
    : JSON.stringify([target.kind, target.releaseImageId, target.partitionId]);
}

function diagnostic(
  modulePath: string | undefined,
  localName: string | undefined,
  detail: Readonly<Record<string, unknown>>,
): NfDiagnostic {
  const reason = "unsupported-external-binding" as const;
  return {
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
    fault: "user",
    reason,
    ...(modulePath === undefined ? {} : { modulePath }),
    ...(localName === undefined ? {} : { localName }),
    repair: {
      id: "choose-supported-execution-profile",
      params: { reason, ...detail },
    },
  };
}

function canonicalDiagnostics(diagnostics: readonly NfDiagnostic[]): readonly NfDiagnostic[] {
  const unique = new Map<string, NfDiagnostic>();
  for (const item of diagnostics) {
    unique.set(
      JSON.stringify([
        item.modulePath ?? "",
        item.localName ?? "",
        item.reason,
        item.repair.params,
      ]),
      item,
    );
  }
  return [...unique.values()].sort(
    (left, right) =>
      compareText(left.modulePath ?? "", right.modulePath ?? "") ||
      compareText(left.localName ?? "", right.localName ?? "") ||
      compareText(JSON.stringify(left.repair.params), JSON.stringify(right.repair.params)),
  );
}

function bindingsByFrom(bindings: readonly LinkedBinding[]): Map<string, LinkedBinding[]> {
  const result = new Map<string, LinkedBinding[]>();
  for (const binding of bindings) {
    const key = bindingKey(binding.from);
    const rows = result.get(key) ?? [];
    rows.push(binding);
    result.set(key, rows);
  }
  return result;
}

function exactExternalSummaries(
  binding: Extract<LinkedBinding, { kind: "external-export" }>,
  summaries: readonly ExternalEffectSummary[],
): readonly ExternalEffectSummary[] {
  const targetKey = exactTargetKey(binding.target);
  return summaries.filter(
    (summary) =>
      exactTargetKey(summary.target) === targetKey &&
      summary.targetModulePath === binding.targetModulePath &&
      summary.exportName === binding.exportName &&
      summary.callAbi === binding.callAbi,
  );
}

function registerRecordEffects(
  view: ProjectRecordEffectsInput["view"],
  value: Extract<RecordEffectsResult, { readonly ok: true }>["value"],
  units: ReadonlyMap<string, LinkedUnitEffectsV1>,
): RecordEffectsResult {
  const result: RecordEffectsResult = Object.freeze({ ok: true, value });
  RECORD_EFFECT_CLAIM_OWNERS.set(result, Object.freeze({ view, value, units }));
  return result;
}

function exportedSignatures(
  exports: LinkedUnitEffectsInput["exports"],
  definitions: ReadonlyMap<string, Signature>,
): LinkedUnitEffectsV1["exported"] {
  return exports
    .flatMap((row) => {
      const signature = definitions.get(row.localName);
      return signature === undefined ? [] : [{ name: row.exportName, signature }];
    })
    .sort((left, right) => compareText(left.name, right.name));
}

/**
 * One unit's effect rows: the whole projection restricted to one
 * module. Same-module callees resolve through its definitions, an internal binding to another
 * unit through that unit's exported signature (`imported`), and external bindings through the
 * exact ESM summaries. The fixed point runs over this module's nodes only, so callee units must be
 * projected first; interpreted value-import cycles are refused, so initialization order is one.
 */
export function projectLinkedUnitEffects(input: LinkedUnitEffectsInput): LinkedUnitEffectsResult {
  const { modulePath, facts } = input;
  if (facts.modulePath !== modulePath) {
    return {
      ok: false,
      diagnostics: [diagnostic(modulePath, undefined, { failure: "missing-module-analysis" })],
    };
  }
  const diagnostics: NfDiagnostic[] = [];
  const definitions = new Map<string, ProjectionNode>();
  for (const [localName, direct] of Object.entries(facts.directFunctions)) {
    const key = bindingKey({ modulePath, localName });
    definitions.set(key, { key, modulePath, localName, direct, callees: [] });
  }
  const initKey = moduleInitKey(modulePath);
  const moduleInitializer: ProjectionNode = {
    key: initKey,
    modulePath,
    direct: unionSignatures(initKey, [{ name: initKey, effects: facts.moduleInitDirect }]),
    callees: [],
  };

  const byFrom = bindingsByFrom(
    input.bindings.filter((binding) => binding.from.modulePath === modulePath),
  );
  const reads = new Set<string>();
  // A callee unit without rows reports its own refusal; this unit adds none for it.
  let blocked = false;
  const resolve = (from: BindingRef): ResolvedCallee | undefined => {
    let current = from;
    const seen = new Set<string>();
    while (true) {
      if (current.modulePath !== modulePath) {
        const imported = input.imported(current);
        if (imported === undefined) {
          diagnostics.push(
            diagnostic(from.modulePath, from.localName, { failure: "unresolved-edge" }),
          );
          return undefined;
        }
        if (imported.kind === "unavailable") {
          blocked = true;
          return undefined;
        }
        reads.add(current.modulePath);
        return { kind: "external", signature: imported.signature };
      }
      const key = bindingKey(current);
      if (definitions.has(key)) return { kind: "definition", key };
      if (seen.has(key)) {
        diagnostics.push(
          diagnostic(from.modulePath, from.localName, { failure: "binding-alias-cycle" }),
        );
        return undefined;
      }
      seen.add(key);
      const next = followBinding(from, byFrom.get(key) ?? [], input.external, diagnostics);
      if (next === undefined) return undefined;
      if ("to" in next) {
        current = next.to;
        continue;
      }
      return next;
    }
  };

  for (const fact of facts.lexicalCalls) {
    const owner =
      fact.caller.kind === "module-init"
        ? moduleInitializer
        : definitions.get(bindingKey({ modulePath, localName: fact.caller.localName }));
    if (owner === undefined) {
      diagnostics.push(
        diagnostic(
          modulePath,
          fact.caller.kind === "definition" ? fact.caller.localName : undefined,
          { failure: "missing-effect-owner" },
        ),
      );
      continue;
    }
    const callee = resolve({ modulePath, localName: fact.calleeLocalName });
    if (callee !== undefined) addCallee(owner, callee);
  }
  for (const entry of input.entries) {
    if (entry.target.modulePath !== modulePath || !definitions.has(bindingKey(entry.target))) {
      diagnostics.push(
        diagnostic(entry.target.modulePath, entry.target.localName, {
          failure: "missing-entry-analysis",
          entryId: entry.entryId,
        }),
      );
    }
  }
  if (diagnostics.length > 0 || blocked) {
    return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  }

  const effective = fixedPoint([...definitions.values(), moduleInitializer]);
  const definitionOutput: LinkedDefinitionEffects[] = [...definitions.values()]
    .sort((left, right) => compareText(left.localName!, right.localName!))
    .map((node) => ({
      definition: { modulePath, localName: node.localName! },
      direct: node.direct,
      effective: effective.get(node.key)!,
    }));
  const local = new Map(definitionOutput.map((row) => [row.definition.localName, row.effective]));
  return {
    ok: true,
    value: freezeClaimOwnerValue({
      modulePath,
      definitions: definitionOutput,
      entries: [...input.entries]
        .sort(
          (left, right) =>
            compareText(left.entryId, right.entryId) || compareRefs(left.target, right.target),
        )
        .map((entry) => ({
          entryId: entry.entryId,
          target: entry.target,
          effective: effective.get(bindingKey(entry.target))!,
        })),
      moduleInitialization: {
        modulePath,
        direct: moduleInitializer.direct.effects,
        effective: effective.get(initKey)!.effects,
      },
      exported: exportedSignatures(input.exports, local),
      reads: [...reads].sort(compareText),
    }),
  };
}

/**
 * The record's effect rows from its units' rows. Each unit read
 * only the exported signatures of units before it in initialization order (a retained
 * signature is not a least fixed point across a cycle); a unit that read a later one is an
 * invariant failure, never a result.
 */
export function composeRecordEffects(
  view: ProjectRecordEffectsInput["view"],
  units: ReadonlyMap<string, LinkedUnitEffectsResult>,
): RecordEffectsResult {
  const missing = view.modules
    .filter((module) => !units.has(module.path))
    .map((module) => diagnostic(module.path, undefined, { failure: "missing-module-analysis" }));
  if (missing.length > 0) return { ok: false, diagnostics: canonicalDiagnostics(missing) };
  const failed = view.modules.flatMap((module) => {
    const result = units.get(module.path)!;
    return result.ok ? [] : [result];
  });
  if (failed.length > 0) {
    const diagnostics = failed.flatMap((result) => result.diagnostics);
    if (diagnostics.length === 0)
      throw new TypeError("linked unit effects are unavailable without a refusal");
    return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  }

  const position = new Map<string, number>();
  for (const step of view.initialization) {
    if (step.kind === "evaluate") position.set(step.modulePath, position.size);
  }
  const rows = new Map<string, LinkedUnitEffectsV1>();
  for (const module of [...view.modules].sort((left, right) =>
    compareText(left.path, right.path),
  )) {
    const unit = (units.get(module.path) as Extract<LinkedUnitEffectsResult, { ok: true }>).value;
    if (unit.modulePath !== module.path)
      throw new TypeError(`linked unit effects of ${module.path} name another module`);
    const at = position.get(module.path);
    for (const read of unit.reads) {
      const readAt = position.get(read);
      if (at === undefined || readAt === undefined || readAt >= at) {
        throw new TypeError(
          `linked unit ${module.path} read ${read}, which does not initialize before it`,
        );
      }
    }
    rows.set(module.path, unit);
  }
  const entryKey = (entryId: string, target: BindingRef) =>
    JSON.stringify([entryId, target.modulePath, target.localName]);
  const recordEntries = new Set(view.entries.map((entry) => entryKey(entry.entryId, entry.target)));
  const unitEntries = [...rows.values()].flatMap((unit) => unit.entries);
  if (
    unitEntries.length !== recordEntries.size ||
    unitEntries.some((entry) => !recordEntries.has(entryKey(entry.entryId, entry.target)))
  ) {
    throw new TypeError("linked unit effect entries differ from the record's entries");
  }
  const value = Object.freeze({
    definitions: Object.freeze([...rows.values()].flatMap((unit) => unit.definitions)),
    entries: Object.freeze(
      unitEntries.sort(
        (left, right) =>
          compareText(left.entryId, right.entryId) || compareRefs(left.target, right.target),
      ),
    ),
    moduleInitializations: Object.freeze(
      [...rows.values()].map((unit) => unit.moduleInitialization),
    ),
  });
  return registerRecordEffects(view, value, rows);
}

/**
 * The per-unit projection over a whole record: every unit in initialization order, then the
 * composition. The cold path of callers that hold a whole record.
 */
export function projectRecordEffectsByUnit(input: ProjectRecordEffectsInput): RecordEffectsResult {
  const moduleFacts = new Map<string, LinkedModuleEffectFacts>();
  const duplicates: NfDiagnostic[] = [];
  for (const facts of input.modules) {
    if (moduleFacts.has(facts.modulePath)) {
      duplicates.push(
        diagnostic(facts.modulePath, undefined, { failure: "duplicate-module-analysis" }),
      );
      continue;
    }
    moduleFacts.set(facts.modulePath, facts);
  }
  if (duplicates.length > 0) {
    const missing = input.view.modules
      .filter((module) => !moduleFacts.has(module.path))
      .map((module) => diagnostic(module.path, undefined, { failure: "missing-module-analysis" }));
    return { ok: false, diagnostics: canonicalDiagnostics([...duplicates, ...missing]) };
  }
  const modules = new Map(input.view.modules.map((module) => [module.path, module]));
  const bindings = new Map<string, LinkedBinding[]>();
  for (const binding of input.view.bindings) {
    const rows = bindings.get(binding.from.modulePath) ?? [];
    rows.push(binding);
    bindings.set(binding.from.modulePath, rows);
  }
  const units = new Map<string, LinkedUnitEffectsResult>();
  for (const step of input.view.initialization) {
    if (step.kind !== "evaluate") continue;
    const module = modules.get(step.modulePath);
    const facts = moduleFacts.get(step.modulePath);
    if (module === undefined || facts === undefined) continue;
    units.set(
      module.path,
      projectLinkedUnitEffects({
        modulePath: module.path,
        facts,
        bindings: bindings.get(module.path) ?? [],
        exports: module.exports,
        entries: input.view.entries.filter((entry) => entry.target.modulePath === module.path),
        imported: (target) => {
          const unit = units.get(target.modulePath);
          if (unit === undefined || !unit.ok) return { kind: "unavailable" };
          const row = unit.value.exported.find((candidate) => candidate.name === target.localName);
          return row === undefined ? undefined : { kind: "signature", signature: row.signature };
        },
        external: input.external,
      }),
    );
  }
  return composeRecordEffects(input.view, units);
}

/** Least fixed point of effective signatures over `nodes` (callees outside are constants). */
function fixedPoint(nodes: readonly ProjectionNode[]): Map<string, Signature> {
  const ordered = [...nodes].sort((left, right) => compareText(left.key, right.key));
  const effective = new Map<string, Signature>(
    ordered.map((node) => [node.key, unionSignatures(node.direct.name, [node.direct])]),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of ordered) {
      const callees = node.callees.map((callee) =>
        callee.kind === "definition" ? effective.get(callee.key)! : callee.signature,
      );
      const next = unionSignatures(node.direct.name, [node.direct, ...callees]);
      if (JSON.stringify(next) !== JSON.stringify(effective.get(node.key))) {
        effective.set(node.key, next);
        changed = true;
      }
    }
  }
  return effective;
}

function calleeKeyOf(callee: ResolvedCallee): string {
  return callee.kind === "definition"
    ? `definition:${callee.key}`
    : `external:${JSON.stringify(callee.signature)}`;
}

function addCallee(owner: ProjectionNode, callee: ResolvedCallee): void {
  const key = calleeKeyOf(callee);
  if (!owner.callees.some((existing) => calleeKeyOf(existing) === key)) owner.callees.push(callee);
}

/**
 * One step of a binding chain from `from`: the next internal cell, an exact external summary, or
 * a refusal (pushed onto `diagnostics`).
 */
function followBinding(
  from: BindingRef,
  candidates: readonly LinkedBinding[],
  external: readonly ExternalEffectSummary[],
  diagnostics: NfDiagnostic[],
): { readonly to: BindingRef } | Extract<ResolvedCallee, { kind: "external" }> | undefined {
  if (candidates.length !== 1) {
    diagnostics.push(
      diagnostic(from.modulePath, from.localName, {
        failure: candidates.length === 0 ? "unresolved-edge" : "ambiguous-linked-slot",
      }),
    );
    return undefined;
  }
  const binding = candidates[0]!;
  if (binding.kind === "internal-cell") return { to: binding.to };
  if (binding.kind === "environment") {
    diagnostics.push(
      diagnostic(from.modulePath, from.localName, {
        failure: "environment-edge-is-not-callable-summary",
      }),
    );
    return undefined;
  }
  const summaries = exactExternalSummaries(binding, external);
  if (summaries.length === 0) {
    diagnostics.push(
      diagnostic(from.modulePath, from.localName, {
        failure: "missing-exact-external-summary",
        target: exactTargetKey(binding.target),
        targetModulePath: binding.targetModulePath,
        exportName: binding.exportName,
        callAbi: binding.callAbi,
      }),
    );
    return undefined;
  }
  const canonicalSignatures = new Map<string, Signature>();
  for (const summary of summaries) {
    const canonical = unionSignatures(binding.exportName, [summary.signature]);
    canonicalSignatures.set(JSON.stringify(canonical), canonical);
  }
  if (canonicalSignatures.size !== 1) {
    diagnostics.push(
      diagnostic(from.modulePath, from.localName, {
        failure: "conflicting-exact-external-summaries",
        target: exactTargetKey(binding.target),
        targetModulePath: binding.targetModulePath,
        exportName: binding.exportName,
        callAbi: binding.callAbi,
      }),
    );
    return undefined;
  }
  return { kind: "external", signature: canonicalSignatures.values().next().value! };
}
