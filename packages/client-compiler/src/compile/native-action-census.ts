/** Detached Router action-use admission and no-rewrite conservation. */
import { isProxy } from "node:util/types";
import {
  authoredUseMarkerForProjectedOccurrence,
  inlineServerFunctionSitesOf,
  printTopLevelDeclWithSites,
  type NormFile,
  type NormProject,
  type PrintImportSpecifiersV1,
} from "@karst/nf-transform";
import { workCount } from "@karst/crypto/work";
import {
  declarationLocalNames,
  forEachRuntimeChild,
  isIssuedContentAddressedNode,
  nativeDataDeclarationParts,
  resolutionCacheV1,
  resolveValueV1,
  type NormNode,
  moduleStatements,
  nodeAtPath,
} from "@karst/nf-core";
import { Call, Ident, InlineServerFunction, RouterServerActionDecl } from "@karst/nf-core/nodes";

import {
  NativeSolidDataCompileError,
  type AdmittedNativeRouterActionEmissionProjection,
  type AdmittedNativeRouterActionProjection,
  type AdmittedNativeRouterActionEmissionUse,
  type EmitRevisionInput,
  type NativeRouterActionEmissionUseInput,
  type NativeRouterActionProjectionInput,
  type NativeRouterActionUseKind,
  type NativeSolidDataCompileReason,
  type SlotId,
} from "./contracts";

const KINDS = new Set<NativeRouterActionUseKind>([
  "call",
  "invoker",
  "bound",
  "form",
  "hook",
  "submissions",
  "submission-operation",
  "delegation-target",
]);

const PROJECTED_OCCURRENCE = new WeakMap<
  AdmittedNativeRouterActionEmissionUse,
  Readonly<{ readonly path: readonly number[]; readonly role: "call" | "value" }>
>();

interface RouterActionDeclarationAt {
  readonly file: NormFile;
  readonly node: NormNode;
  /** The child-index path of `node` from its module root. */
  readonly at: readonly number[];
}

/** The child-index paths of a module's runtime Router server action and query declarations. */
export interface RouterServerDeclarationPathsV1 {
  readonly RouterServerActionDecl: readonly (readonly number[])[];
  readonly RouterServerQueryDecl: readonly (readonly number[])[];
}

/**
 * A function of the module's content alone, so it is kept by the module's content id: every
 * client-input call walks every compiled and verified module for these, on every edit. Least
 * recently used first out.
 */
const ROUTER_SERVER_DECLARATION_PATHS = new Map<string, RouterServerDeclarationPathsV1>();
const ROUTER_SERVER_DECLARATION_PATH_LIMIT = 1024;

export function routerServerDeclarationPathsV1(module: NormNode): RouterServerDeclarationPathsV1 {
  const key = isIssuedContentAddressedNode(module) ? module.id : undefined;
  const recalled = key === undefined ? undefined : ROUTER_SERVER_DECLARATION_PATHS.get(key);
  if (recalled !== undefined) {
    ROUTER_SERVER_DECLARATION_PATHS.delete(key!);
    ROUTER_SERVER_DECLARATION_PATHS.set(key!, recalled);
    workCount("client-executor.client-input.router-server-declarations.reused");
    return recalled;
  }
  workCount("client-executor.client-input.router-server-declarations.derived");
  const actions: (readonly number[])[] = [];
  const queries: (readonly number[])[] = [];
  const path: number[] = [];
  // Runtime-analysis walker: finds runtime router declarations; types hold none.
  const visit = (node: NormNode): void => {
    if (node.kind === "RouterServerActionDecl") actions.push(Object.freeze([...path]));
    else if (node.kind === "RouterServerQueryDecl") queries.push(Object.freeze([...path]));
    forEachRuntimeChild(node, (child, index) => {
      path.push(index);
      visit(child);
      path.pop();
    });
  };
  visit(module);
  const paths = Object.freeze({
    RouterServerActionDecl: Object.freeze(actions),
    RouterServerQueryDecl: Object.freeze(queries),
  });
  if (key !== undefined) {
    ROUTER_SERVER_DECLARATION_PATHS.set(key, paths);
    if (ROUTER_SERVER_DECLARATION_PATHS.size > ROUTER_SERVER_DECLARATION_PATH_LIMIT)
      ROUTER_SERVER_DECLARATION_PATHS.delete(ROUTER_SERVER_DECLARATION_PATHS.keys().next().value!);
  }
  return paths;
}

function routerActionDeclarations(project: NormProject): readonly RouterActionDeclarationAt[] {
  const out: RouterActionDeclarationAt[] = [];
  for (const file of project.files) {
    for (const at of routerServerDeclarationPathsV1(file.nf).RouterServerActionDecl) {
      out.push({ file, node: nodeAtPath(file.nf, at)!, at: [...at] });
    }
  }
  return out;
}

export function admitNativeRouterActionProjection(
  project: NormProject,
  input: unknown,
): AdmittedNativeRouterActionProjection {
  const projection = ordinaryRecord(
    input,
    ["actions", "roots", "emission"],
    "managed action projection shape is not closed",
  );
  const actions = denseArray(
    projection["actions"],
    "managed action candidates are not a dense array",
  ).map((value) => {
    const row = ordinaryRecord(
      value,
      ["actionProjectionId", "declarationSiteId", "serverReferenceId"],
      "managed action candidate shape is not closed",
    );
    if (
      !identity(row["actionProjectionId"]) ||
      !identity(row["declarationSiteId"]) ||
      !identity(row["serverReferenceId"])
    ) {
      return fail("managed action candidate identity is malformed");
    }
    return freeze({
      actionProjectionId: row["actionProjectionId"],
      declarationSiteId: row["declarationSiteId"],
      serverReferenceId: row["serverReferenceId"],
    });
  });
  const actionById = new Map(actions.map((row) => [row.actionProjectionId, row] as const));
  const managedDeclarations = routerActionDeclarations(project);
  /** The module declaring each root's source function, where an inline source's reference is generated. */
  const sourcePaths = new Map<string, string>();
  const modules = new Map(project.files.map((file) => [file.path, file.nf] as const));
  const resolution = { moduleAt: (path: string) => modules.get(path) };
  const resolutionCache = resolutionCacheV1();
  if (actionById.size !== actions.length) fail("managed action candidate identity is duplicated");
  const roots = denseArray(projection["roots"], "managed action roots are not a dense array").map(
    (value) => {
      const raw = ordinaryRecord(
        value,
        (() => {
          const base = [
            "actionRootId",
            "declarationId",
            "declarationOccurrencePath",
            "modulePath",
            "exportName",
            "sourceKind",
            "sourceDeclarationId",
            "serverReferenceId",
            "actionProjectionId",
          ];
          return value !== null &&
            typeof value === "object" &&
            Object.hasOwn(value, "inlineReferenceExportName")
            ? [...base, "inlineReferenceExportName"]
            : base;
        })(),
        "managed action root shape is not closed",
      );
      if (
        !identity(raw["actionRootId"]) ||
        !identity(raw["declarationId"]) ||
        !identity(raw["declarationOccurrencePath"]) ||
        !identity(raw["modulePath"]) ||
        !identity(raw["exportName"]) ||
        !identity(raw["sourceDeclarationId"]) ||
        !identity(raw["serverReferenceId"]) ||
        !identity(raw["actionProjectionId"]) ||
        (raw["sourceKind"] !== "named" && raw["sourceKind"] !== "inline")
      )
        fail("managed action root identity is malformed");
      const inlineReferenceExportName = raw["inlineReferenceExportName"];
      if (
        (raw["sourceKind"] === "inline" && !identity(inlineReferenceExportName)) ||
        (raw["sourceKind"] === "named" && inlineReferenceExportName !== undefined)
      )
        fail("managed action inline export disagrees with source kind");
      // By occurrence: one module may hold the same declaration in two components.
      const declarations = managedDeclarations.filter(
        (row) =>
          row.file.path === raw["modulePath"] &&
          row.node.id === raw["declarationId"] &&
          occurrencePathOf(row.at) === raw["declarationOccurrencePath"],
      );
      if (declarations.length !== 1)
        fail(
          `managed action ${JSON.stringify(raw["actionRootId"])} has no exact RouterServerActionDecl`,
        );
      const { file, node: declaration, at } = declarations[0]!;
      const parts = nativeDataDeclarationParts(declaration);
      if (parts === null || parts.name !== raw["exportName"])
        fail("managed action root binding disagrees with NF");
      const call = RouterServerActionDecl.is(declaration)
        ? RouterServerActionDecl.call(declaration)
        : undefined;
      const source =
        call !== undefined && Call.is(call) && Call.argCount(call) > 0
          ? Call.arg(call, 0)
          : undefined;
      if (source === undefined) fail("managed action lost its exact source runtime argument");
      // The source is the inline function itself or names its declaration directly, through
      // `const` aliases or imports, as classification resolves it.
      if (raw["sourceKind"] === "named" && !Ident.is(source))
        fail("managed named action source is not an exact reference");
      const resolved = resolveValueV1(
        resolution,
        file.path,
        [...at, RouterServerActionDecl.slots.call, Call.argSlot(call!, 0)],
        { cache: resolutionCache },
      ).value;
      if (resolved.kind !== "node" || resolved.node.id !== raw["sourceDeclarationId"]) {
        fail(
          `managed ${raw["sourceKind"]} action source does not resolve to its admitted declaration`,
        );
      }
      // By occurrence: one module may hold the same inline body twice, each its own server function.
      const sourceOccurrence = occurrencePathOf(resolved.occurrence);
      if (
        raw["sourceKind"] === "inline" &&
        (!InlineServerFunction.is(resolved.node) ||
          inlineServerFunctionSitesOf(modules.get(resolved.path)!, resolved.path).filter(
            (site) =>
              site.declarationId === raw["sourceDeclarationId"] &&
              occurrencePathOf(site.nodePath) === sourceOccurrence,
          ).length !== 1)
      ) {
        fail("managed inline action lost its exact admitted body");
      }
      sourcePaths.set(raw["actionRootId"], resolved.path);
      const action = actionById.get(raw["actionProjectionId"]);
      if (
        action === undefined ||
        action.declarationSiteId !== raw["declarationId"] ||
        action.serverReferenceId !== raw["serverReferenceId"]
      )
        fail("managed action root does not join exactly one candidate");
      return freeze({
        actionRootId: raw["actionRootId"],
        declarationId: raw["declarationId"],
        declarationOccurrencePath: raw["declarationOccurrencePath"],
        modulePath: raw["modulePath"],
        exportName: raw["exportName"],
        sourceKind: raw["sourceKind"],
        sourceDeclarationId: raw["sourceDeclarationId"],
        serverReferenceId: raw["serverReferenceId"],
        actionProjectionId: raw["actionProjectionId"],
        ...(inlineReferenceExportName === undefined ? {} : { inlineReferenceExportName }),
      }) as NativeRouterActionProjectionInput["roots"][number];
    },
  );
  if (
    roots.length !== actions.length ||
    new Set(roots.map((row) => row.actionRootId)).size !== roots.length
  ) {
    fail("managed root/action candidate join is incomplete or duplicated");
  }
  // Each root names one declaration occurrence; equal counts and distinct occurrences make the join exact.
  if (
    managedDeclarations.length !== roots.length ||
    new Set(roots.map((root) => `${root.modulePath}\0${root.declarationOccurrencePath}`)).size !==
      roots.length
  )
    fail("managed action projection does not cover the exact RouterServerActionDecl roster");
  const emission = denseArray(
    projection["emission"],
    "managed action emission facts are not a dense array",
  ).map((value) => {
    const row = ordinaryRecord(
      value,
      ["kind", "side", "modulePath", "exportName", "projectionId"],
      "managed action emission fact shape is not closed",
    );
    if (
      (row["kind"] !== "action" && row["kind"] !== "server-reference") ||
      (row["side"] !== "client" && row["side"] !== "server") ||
      !identity(row["modulePath"]) ||
      !identity(row["exportName"]) ||
      !identity(row["projectionId"])
    )
      fail("managed action emission fact is malformed");
    return freeze({
      kind: row["kind"],
      side: row["side"],
      modulePath: row["modulePath"],
      exportName: row["exportName"],
      projectionId: row["projectionId"],
    }) as NativeRouterActionProjectionInput["emission"][number];
  });
  const emissionKeys = new Set(
    emission.map(
      (row) =>
        `${row.kind}\0${row.side}\0${row.modulePath}\0${row.exportName}\0${row.projectionId}`,
    ),
  );
  // One action fact per root, and one generated reference per inline source: several actions
  // may name one inline source.
  const expectedEmissionCount =
    roots.length +
    new Set(roots.filter((row) => row.sourceKind === "inline").map((row) => row.serverReferenceId))
      .size;
  if (emission.length !== expectedEmissionCount || emissionKeys.size !== emission.length) {
    fail("managed action emission plan is not the exact candidate roster");
  }
  for (const root of roots) {
    const actionFacts = emission.filter(
      (row) => row.kind === "action" && row.projectionId === root.actionProjectionId,
    );
    if (
      actionFacts.length !== 1 ||
      actionFacts[0]!.side !== "client" ||
      actionFacts.some(
        (row) => row.modulePath !== root.modulePath || row.exportName !== root.exportName,
      )
    )
      fail("managed action emission plan is incomplete");
    if (root.sourceKind === "inline") {
      const referenceFacts = emission.filter(
        (row) => row.kind === "server-reference" && row.projectionId === root.serverReferenceId,
      );
      if (
        referenceFacts.length !== 1 ||
        referenceFacts[0]!.side !== "server" ||
        referenceFacts.some(
          (row) =>
            row.modulePath !== sourcePaths.get(root.actionRootId) ||
            row.exportName !== root.inlineReferenceExportName,
        )
      )
        fail("managed inline action reference emission plan is incomplete");
    } else if (
      emission.some(
        (row) => row.kind === "server-reference" && row.projectionId === root.serverReferenceId,
      )
    ) {
      fail("managed named action has an unauthorized generated reference emission");
    }
  }
  return freeze({
    actions: Object.freeze(actions),
    roots: Object.freeze(roots),
    emission: Object.freeze(emission),
  });
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

/** The path spelling action roots and source-use rows share (`root.0.2`). */
function occurrencePathOf(at: readonly number[]): string {
  return `root${at.map((step) => `.${step}`).join("")}`;
}

function fail(
  detail: string,
  slot: SlotId = "<project>" as SlotId,
  reason: NativeSolidDataCompileReason = "malformed-admission",
  occurrenceId?: string,
  cause?: unknown,
): never {
  throw new NativeSolidDataCompileError(slot, reason, detail, occurrenceId, cause);
}

function ordinaryRecord(
  value: unknown,
  keys: readonly string[],
  detail: string,
): Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    return fail(detail);
  const own = Reflect.ownKeys(value);
  if (
    own.length !== keys.length ||
    own.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    return fail(detail);
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor))
      return fail(detail);
    out[key] = descriptor.value;
  }
  return out;
}

function denseArray(value: unknown, detail: string): readonly unknown[] {
  if (!Array.isArray(value) || isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return fail(detail);
  }
  if (!value.every((_entry, index) => Object.hasOwn(value, index))) return fail(detail);
  return value;
}

function identity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/u.test(value);
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function sourceLocation(value: unknown): NativeRouterActionEmissionUseInput["sourceUse"] {
  const row = ordinaryRecord(
    value,
    ["path", "start", "end", "role", "occurrencePath"],
    "source-use shape is not closed",
  );
  if (
    typeof row["path"] !== "string" ||
    typeof row["start"] !== "number" ||
    !Number.isSafeInteger(row["start"]) ||
    row["start"] < 0 ||
    typeof row["end"] !== "number" ||
    !Number.isSafeInteger(row["end"]) ||
    row["end"] <= row["start"] ||
    (row["role"] !== "call" && row["role"] !== "value") ||
    typeof row["occurrencePath"] !== "string" ||
    !/^root(?:\.(?:0|[1-9]\d*))+$/u.test(row["occurrencePath"])
  )
    return fail("source-use coordinates are malformed");
  return freeze({
    path: row["path"],
    start: row["start"],
    end: row["end"],
    role: row["role"],
    occurrencePath: row["occurrencePath"],
  });
}

function printedUse(value: unknown): NativeRouterActionEmissionUseInput["printed"] {
  const row = ordinaryRecord(
    value,
    ["useSiteId", "role", "startLine", "startColumn", "endLine", "endColumn"],
    "printed-use shape is not closed",
  );
  if (
    !identity(row["useSiteId"]) ||
    (row["role"] !== "call" && row["role"] !== "value") ||
    !positive(row["startLine"]) ||
    !positive(row["startColumn"]) ||
    !positive(row["endLine"]) ||
    !positive(row["endColumn"]) ||
    row["startLine"] > row["endLine"] ||
    (row["startLine"] === row["endLine"] && row["startColumn"] >= row["endColumn"])
  )
    return fail("printed-use coordinates are malformed");
  return freeze({
    useSiteId: row["useSiteId"],
    role: row["role"],
    startLine: row["startLine"],
    startColumn: row["startColumn"],
    endLine: row["endLine"],
    endColumn: row["endColumn"],
  });
}

function occurrenceIndices(value: string): readonly number[] | null {
  if (!/^root(?:\.(?:0|[1-9]\d*))*$/u.test(value)) return null;
  if (value === "root") return Object.freeze([]);
  return Object.freeze(value.slice("root.".length).split(".").map(Number));
}

interface DeclarationOwnerV1 {
  readonly file: NormFile;
  readonly declaration: NormNode;
  readonly index: number;
}

/** Every top-level declaration of `project` under each slot it declares, built on first lookup. */
function declarationOwners(
  project: NormProject,
): (ownerSlot: SlotId) => readonly DeclarationOwnerV1[] {
  let bySlot: Map<string, DeclarationOwnerV1[]> | undefined;
  return (ownerSlot) => {
    if (bySlot === undefined) {
      bySlot = new Map();
      for (const file of project.files) {
        for (const [index, declaration] of moduleStatements(file.nf).entries()) {
          // A declaration counts once under a slot however many of its names share it.
          for (const name of new Set(declarationLocalNames(declaration))) {
            const slot = `${file.path}#${name}`;
            const owners = bySlot.get(slot);
            if (owners === undefined) bySlot.set(slot, [{ file, declaration, index }]);
            else owners.push({ file, declaration, index });
          }
        }
      }
    }
    return bySlot.get(ownerSlot) ?? [];
  };
}

function exactOwner(
  ownersAt: (ownerSlot: SlotId) => readonly DeclarationOwnerV1[],
  ownerSlot: SlotId,
): DeclarationOwnerV1 {
  const owners = ownersAt(ownerSlot);
  if (owners.length !== 1) {
    return fail(
      `owner ${JSON.stringify(ownerSlot)} has no exact canonical declaration`,
      ownerSlot,
      "source-correlation",
    );
  }
  return owners[0]!;
}

function projectedOccurrencePath(
  ownersAt: (ownerSlot: SlotId) => readonly DeclarationOwnerV1[],
  row: NativeRouterActionEmissionUseInput,
): readonly number[] {
  const owner = exactOwner(ownersAt, row.ownerSlot);
  const indices = occurrenceIndices(row.sourceUse.occurrencePath);
  const occurrence = indices === null ? undefined : nodeAtPath(owner.file.nf, indices);
  if (
    row.sourceUse.path !== owner.file.path ||
    indices === null ||
    indices.length < 2 ||
    indices[0] !== owner.index ||
    occurrence === undefined ||
    (row.sourceUse.role === "call" && !Call.is(occurrence)) ||
    (row.sourceUse.role === "value" && occurrence.kind !== "Ident")
  ) {
    return fail(
      `occurrence ${JSON.stringify(row.emissionOccurrenceId)} source-use has no exact canonical correspondence`,
      row.ownerSlot,
      "source-correlation",
      row.emissionOccurrenceId,
    );
  }
  if (row.expectedText.length === 0) {
    return fail(
      `occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no expected printed bytes`,
      row.ownerSlot,
      "source-correlation",
      row.emissionOccurrenceId,
    );
  }
  return Object.freeze(indices.slice(1));
}

export function admitNativeRouterActionEmission(
  project: NormProject,
  input: unknown,
): AdmittedNativeRouterActionEmissionProjection {
  const projection = ordinaryRecord(
    input,
    ["occurrenceIds", "uses"],
    "action-use projection shape is not closed",
  );
  const rawOccurrenceIds = denseArray(
    projection["occurrenceIds"],
    "action-use occurrence roster is not an ordinary dense array",
  );
  if (
    !rawOccurrenceIds.every(identity) ||
    new Set(rawOccurrenceIds).size !== rawOccurrenceIds.length
  )
    return fail(
      "action-use occurrence roster is missing or duplicated",
      "<project>" as SlotId,
      "duplicate-occurrence",
    );
  const occurrenceIds = [...rawOccurrenceIds] as string[];
  const ids = new Set<string>();
  const spans = new Set<string>();
  const ownersAt = declarationOwners(project);
  const rows = denseArray(
    projection["uses"],
    "action-use roster is not an ordinary dense array",
  ).map((value) => {
    const row = ordinaryRecord(
      value,
      [
        "emissionOccurrenceId",
        "actionUseSiteIds",
        "kinds",
        "ownerSlot",
        "sourceUse",
        "printed",
        "expectedText",
        ...(value !== null &&
        typeof value === "object" &&
        Object.hasOwn(value, "delegationTargetIds")
          ? ["delegationTargetIds"]
          : []),
      ],
      "action-use row shape is not closed",
    );
    if (
      !identity(row["emissionOccurrenceId"]) ||
      !identity(row["ownerSlot"]) ||
      typeof row["expectedText"] !== "string" ||
      row["expectedText"].length === 0
    ) {
      return fail("action-use identity is malformed");
    }
    const actionUseSiteIds = denseArray(
      row["actionUseSiteIds"],
      "action-use IDs are not a dense array",
    );
    if (
      !actionUseSiteIds.every(identity) ||
      new Set(actionUseSiteIds).size !== actionUseSiteIds.length
    ) {
      return fail("action-use IDs are malformed", row["ownerSlot"] as SlotId);
    }
    const kinds = denseArray(row["kinds"], "action-use kinds are not a dense array");
    if (
      kinds.length === 0 ||
      !kinds.every(
        (kind): kind is NativeRouterActionUseKind =>
          typeof kind === "string" && KINDS.has(kind as NativeRouterActionUseKind),
      ) ||
      new Set(kinds).size !== kinds.length
    )
      return fail("action-use kinds are malformed", row["ownerSlot"] as SlotId);
    const isDelegationTarget = kinds.length === 1 && kinds[0] === "delegation-target";
    if (
      isDelegationTarget !== (actionUseSiteIds.length === 0) ||
      (kinds.includes("delegation-target") && !isDelegationTarget)
    ) {
      return fail(
        "action-use IDs disagree with delegation target kind",
        row["ownerSlot"] as SlotId,
      );
    }
    const delegationTargetIds =
      row["delegationTargetIds"] === undefined
        ? undefined
        : denseArray(row["delegationTargetIds"], "delegation targets are not a dense array");
    if (
      delegationTargetIds !== undefined &&
      (delegationTargetIds.length === 0 ||
        !delegationTargetIds.every(identity) ||
        new Set(delegationTargetIds).size !== delegationTargetIds.length ||
        kinds.length !== 1 ||
        kinds[0] !== "call")
    ) {
      return fail("delegation target references are malformed", row["ownerSlot"] as SlotId);
    }
    const sourceUse = sourceLocation(row["sourceUse"]);
    const printed = printedUse(row["printed"]);
    if (
      (isDelegationTarget && sourceUse.role !== "call") ||
      (delegationTargetIds !== undefined && sourceUse.role !== "value")
    ) {
      return fail(
        "delegation target or transfer has the wrong occurrence role",
        row["ownerSlot"] as SlotId,
      );
    }
    if (
      printed.useSiteId !== row["emissionOccurrenceId"] ||
      printed.role !== sourceUse.role ||
      ids.has(row["emissionOccurrenceId"]) ||
      actionUseSiteIds.some((id) => ids.has(id))
    )
      return fail("action-use occurrence is missing or duplicated", row["ownerSlot"] as SlotId);
    const span = `${row["ownerSlot"]}\0${printed.startLine}\0${printed.startColumn}\0${printed.endLine}\0${printed.endColumn}`;
    if (spans.has(span))
      return fail("action-use printed span is duplicated", row["ownerSlot"] as SlotId);
    spans.add(span);
    ids.add(row["emissionOccurrenceId"]);
    for (const id of actionUseSiteIds) ids.add(id);
    const admitted: AdmittedNativeRouterActionEmissionUse = freeze({
      emissionOccurrenceId: row["emissionOccurrenceId"],
      actionUseSiteIds: Object.freeze([...actionUseSiteIds] as string[]),
      kinds: Object.freeze([...kinds]),
      ownerSlot: row["ownerSlot"] as SlotId,
      sourceUse,
      printed,
      expectedText: row["expectedText"],
      ...(delegationTargetIds === undefined
        ? {}
        : { delegationTargetIds: Object.freeze([...delegationTargetIds] as string[]) }),
    });
    const projectedPath = projectedOccurrencePath(ownersAt, admitted);
    PROJECTED_OCCURRENCE.set(
      admitted,
      Object.freeze({
        path: projectedPath,
        role: admitted.sourceUse.role,
      }),
    );
    return admitted;
  });
  const targetIds = new Set(
    rows
      .filter((row) => row.kinds.includes("delegation-target"))
      .map((row) => row.emissionOccurrenceId),
  );
  const referencedTargets = new Set(rows.flatMap((row) => row.delegationTargetIds ?? []));
  if (
    targetIds.size !== referencedTargets.size ||
    [...referencedTargets].some((id) => !targetIds.has(id))
  ) {
    return fail("delegation targets are missing or unreferenced");
  }
  rows.sort(
    (left, right) =>
      compareCodeUnits(left.ownerSlot, right.ownerSlot) ||
      left.printed.startLine - right.printed.startLine ||
      left.printed.startColumn - right.printed.startColumn ||
      compareCodeUnits(left.emissionOccurrenceId, right.emissionOccurrenceId),
  );
  const rowIds = rows.map((row) => row.emissionOccurrenceId);
  const expected = new Set(occurrenceIds);
  const actual = new Set(rowIds);
  const missing = occurrenceIds.find((id) => !actual.has(id));
  if (missing !== undefined) {
    return fail(
      `action-use projection is missing occurrence ${JSON.stringify(missing)}`,
      "<project>" as SlotId,
      "missing-occurrence",
      missing,
    );
  }
  const leftover = rowIds.find((id) => !expected.has(id));
  if (leftover !== undefined || rowIds.length !== occurrenceIds.length) {
    return fail(
      `action-use projection has leftover occurrence ${JSON.stringify(leftover ?? "<duplicate>")}`,
      "<project>" as SlotId,
      "leftover-occurrence",
      leftover,
    );
  }
  if (rowIds.some((id, index) => occurrenceIds[index] !== id)) {
    return fail("action-use occurrence roster is not canonical", "<project>" as SlotId);
  }
  return freeze({
    occurrenceIds: Object.freeze(occurrenceIds),
    uses: Object.freeze(rows),
  });
}

/** Reprint one admitted occurrence against a directive-replaced declaration. */
export function projectedNativeRouterActionUseRecord(
  row: AdmittedNativeRouterActionEmissionUse,
  projectedDeclaration: NormNode,
  specifiers: PrintImportSpecifiersV1,
): AdmittedNativeRouterActionEmissionUse["printed"] {
  const occurrence = PROJECTED_OCCURRENCE.get(row);
  if (occurrence === undefined) {
    return fail(
      `occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no admitted projected path`,
      row.ownerSlot,
      "source-correlation",
      row.emissionOccurrenceId,
    );
  }
  const marker = authoredUseMarkerForProjectedOccurrence(
    row.emissionOccurrenceId,
    occurrence.role,
    occurrence.path,
    projectedDeclaration,
  );
  const records = printTopLevelDeclWithSites(
    projectedDeclaration,
    [marker],
    specifiers,
  ).authoredUseRecords;
  if (records.length !== 1 || records[0]!.useSiteId !== row.emissionOccurrenceId) {
    return fail(
      `occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no exact projected marker`,
      row.ownerSlot,
      "emitted-source-mismatch",
      row.emissionOccurrenceId,
    );
  }
  return records[0]!;
}

function offsetNativeRouterActionUse(
  row: AdmittedNativeRouterActionEmissionUse,
  lineOffset: number,
): AdmittedNativeRouterActionEmissionUse {
  if (lineOffset === 0) return row;
  return freeze({
    ...row,
    printed: freeze({
      ...row.printed,
      startLine: row.printed.startLine + lineOffset,
      endLine: row.printed.endLine + lineOffset,
    }),
  });
}

function printedPosition(
  source: string,
  offset: number,
): Readonly<{ line: number; column: number }> {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset; index += 1) {
    if (source.charCodeAt(index) !== 10) continue;
    line += 1;
    lineStart = index + 1;
  }
  return Object.freeze({ line, column: offset - lineStart + 1 });
}

/** Rebase an authenticated action-use marker after a directive body is replaced by its stub. */
export function rebaseNativeRouterActionUse(
  row: AdmittedNativeRouterActionEmissionUse,
  lineOffset: number,
  emittedSource: string,
): AdmittedNativeRouterActionEmissionUse {
  const shifted = offsetNativeRouterActionUse(row, lineOffset);
  const shiftedStart = offsetOf(
    emittedSource,
    shifted.printed.startLine,
    shifted.printed.startColumn,
  );
  const shiftedEnd = offsetOf(emittedSource, shifted.printed.endLine, shifted.printed.endColumn);
  if (
    shiftedStart !== undefined &&
    shiftedEnd !== undefined &&
    emittedSource.slice(shiftedStart, shiftedEnd) === row.expectedText
  )
    return shifted;

  const start = emittedSource.indexOf(row.expectedText);
  if (start < 0 || emittedSource.indexOf(row.expectedText, start + 1) >= 0) {
    return fail(
      `occurrence ${JSON.stringify(row.emissionOccurrenceId)} cannot be uniquely rebased after directive replacement`,
      row.ownerSlot,
      "emitted-source-mismatch",
      row.emissionOccurrenceId,
    );
  }
  const end = start + row.expectedText.length;
  const startPosition = printedPosition(emittedSource, start);
  const endPosition = printedPosition(emittedSource, end);
  return freeze({
    ...row,
    printed: freeze({
      ...row.printed,
      startLine: startPosition.line,
      startColumn: startPosition.column,
      endLine: endPosition.line,
      endColumn: endPosition.column,
    }),
  });
}

function offsetOf(source: string, line: number, column: number): number | undefined {
  let offset = 0;
  let current = 1;
  while (current < line) {
    const next = source.indexOf("\n", offset);
    if (next < 0) return undefined;
    offset = next + 1;
    current += 1;
  }
  const absolute = offset + column - 1;
  return absolute <= source.length ? absolute : undefined;
}

/** Every detached marker must hit one non-empty authored occurrence exactly once. */
export function assertNativeRouterActionUsesForRevision(
  input: Pick<EmitRevisionInput, "declarations" | "nativeRouterActionEmission">,
): void {
  if (input.nativeRouterActionEmission === undefined) return;
  const declarations = new Map(
    input.declarations.map((declaration) => [declaration.def, declaration]),
  );
  const expected = new Set(input.nativeRouterActionEmission.occurrenceIds);
  const consumed = new Set<string>();
  for (const row of input.nativeRouterActionEmission.uses) {
    if (!expected.has(row.emissionOccurrenceId)) {
      fail(
        `action-use roster has leftover occurrence ${JSON.stringify(row.emissionOccurrenceId)}`,
        row.ownerSlot,
        "leftover-occurrence",
        row.emissionOccurrenceId,
      );
    }
    const declaration = declarations.get(row.ownerSlot);
    if (declaration === undefined) {
      fail(
        `occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no emitted owner`,
        row.ownerSlot,
      );
    }
    const start = offsetOf(declaration.source, row.printed.startLine, row.printed.startColumn);
    const end = offsetOf(declaration.source, row.printed.endLine, row.printed.endColumn);
    if (start === undefined || end === undefined || start >= end)
      fail(
        `occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no exact emitted marker`,
        row.ownerSlot,
        "emitted-source-mismatch",
        row.emissionOccurrenceId,
      );
    if (declaration.source.slice(start, end) !== row.expectedText) {
      fail(
        `occurrence ${JSON.stringify(row.emissionOccurrenceId)} emitted bytes changed`,
        row.ownerSlot,
        "emitted-source-mismatch",
        row.emissionOccurrenceId,
      );
    }
    if (consumed.has(row.emissionOccurrenceId)) {
      fail(
        `occurrence ${JSON.stringify(row.emissionOccurrenceId)} was consumed more than once`,
        row.ownerSlot,
        "duplicate-occurrence",
        row.emissionOccurrenceId,
      );
    }
    consumed.add(row.emissionOccurrenceId);
    expected.delete(row.emissionOccurrenceId);
  }
  if (expected.size > 0) {
    const missing = [...expected].sort(compareCodeUnits)[0]!;
    fail(
      `action-use roster is missing occurrence ${JSON.stringify(missing)}`,
      "<project>" as SlotId,
      "missing-occurrence",
      missing,
    );
  }
}
