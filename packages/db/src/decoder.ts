/**
 * Drizzle-shaped NF decoder.
 *
 * The gate owns entity identity; Drizzle table objects do not. Callers first
 * resolve authored imports against the generated-schema export roster, then
 * pass the resulting local-to-entity bindings here. An unresolved value is
 * deliberately wide (`db.*`), never guessed from its spelling or type.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { someRuntimeChild, type NormNode } from "@karst/nf-core";
import {
  ArrayLit,
  Call,
  Cond,
  Ident,
  Index,
  Member,
  MethodProp,
  ObjectLit,
  Prop,
  StrLit,
} from "@karst/nf-core/nodes";

export interface ImportBinding {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
}

/** One export minted by the project's generated schema module. */
export interface GeneratedTableExport {
  readonly specifier: string;
  readonly exported: string;
  readonly entity: string;
}

/** Analyzer-facing identity for a table import after project resolution. */
export interface TableImport {
  readonly local: string;
  readonly entity: string;
  /** Exact export selected through a generated-schema namespace import. */
  readonly exported?: string;
}

export interface DrizzleOperatorImport {
  readonly local: string;
  readonly operator: DrizzlePureImport;
}

/** Drizzle helpers whose evaluation is pure and carries no package authority. */
export const DRIZZLE_PURE_IMPORT_NAMES = Object.freeze([
  "eq",
  "gt",
  "sql",
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "countDistinct",
  "alias",
] as const);

export type DrizzlePureImport = (typeof DRIZZLE_PURE_IMPORT_NAMES)[number];

const DRIZZLE_PURE_IMPORTS: ReadonlySet<string> = new Set(DRIZZLE_PURE_IMPORT_NAMES);

const DRIZZLE_OPERATOR_SPECIFIERS: ReadonlySet<string> = new Set([
  "drizzle-orm",
  "drizzle-orm/pg-core",
]);

export interface DatabaseImportResolution {
  /**
   * One row per resolved local, and one per generated export for a namespace local, sorted by
   * local then export: the service and the host re-deriving its operation rows read this order.
   */
  readonly tables: readonly TableImport[];
  readonly operators: readonly DrizzleOperatorImport[];
  /** Imports that looked relevant but had no single gate-owned identity. */
  readonly unresolved: readonly ImportBinding[];
}

/**
 * Resolve source imports without consulting TypeScript types. A generated
 * export must have exactly one matching gate-owned row; ambiguity is reported
 * as unresolved so the effect decoder widens loudly instead of choosing.
 */
export function resolveDatabaseImports(
  imports: readonly ImportBinding[],
  generatedTables: readonly GeneratedTableExport[],
): DatabaseImportResolution {
  const byExport = new Map<string, GeneratedTableExport[]>();
  for (const row of generatedTables) {
    const key = `${row.specifier}\u0000${row.exported}`;
    const group = byExport.get(key);
    if (group) group.push(row);
    else byExport.set(key, [row]);
  }

  const tables: TableImport[] = [];
  const operators: DrizzleOperatorImport[] = [];
  const unresolved: ImportBinding[] = [];
  const localCounts = new Map<string, number>();
  for (const binding of imports) {
    localCounts.set(binding.local, (localCounts.get(binding.local) ?? 0) + 1);
  }

  for (const binding of imports) {
    if (localCounts.get(binding.local) !== 1) {
      unresolved.push(binding);
      continue;
    }

    if (
      DRIZZLE_OPERATOR_SPECIFIERS.has(binding.specifier) &&
      DRIZZLE_PURE_IMPORTS.has(binding.imported)
    ) {
      operators.push({
        local: binding.local,
        operator: binding.imported as DrizzlePureImport,
      });
      continue;
    }

    const matches = byExport.get(`${binding.specifier}\u0000${binding.imported}`) ?? [];
    if (binding.imported === "*") {
      const namespaceRows = generatedTables.filter((row) => row.specifier === binding.specifier);
      if (namespaceRows.length > 0) {
        tables.push(
          ...namespaceRows.map((row) => ({
            local: binding.local,
            entity: row.entity,
            exported: row.exported,
          })),
        );
      } else if (generatedTables.some((row) => row.specifier === binding.specifier)) {
        unresolved.push(binding);
      }
    } else if (matches.length === 1) {
      tables.push({ local: binding.local, entity: matches[0]!.entity });
    } else if (
      matches.length > 1 ||
      generatedTables.some((row) => row.specifier === binding.specifier)
    ) {
      unresolved.push(binding);
    }
  }

  return {
    tables: Object.freeze(
      tables.sort(
        (a, b) =>
          canonicalBytewiseCompare(a.local, b.local) ||
          canonicalBytewiseCompare(a.exported ?? "", b.exported ?? ""),
      ),
    ),
    operators: Object.freeze(operators),
    unresolved: Object.freeze(unresolved),
  };
}

export type DatabaseEffectTier = "exact" | "entity" | "envelope";

export interface DecodedDatabaseEffect {
  readonly kind: "reads" | "writes";
  readonly subject: string;
  readonly tier: DatabaseEffectTier;
  /** Exact updated/inserted fields. Absence means entity-wide. */
  readonly fields?: readonly string[];
}

export interface DecodedDatabaseCall {
  readonly effects: readonly DecodedDatabaseEffect[];
  readonly operation: "select" | "insert" | "update" | "delete" | "execute";
  /**
   * Present only for an insert whose `.values(...)` argument is an array
   * literal without spread elements: its authored element count. A computed
   * or spread row list has no static count and is checked when captured.
   */
  readonly literalInsertRows?: number;
}

export interface DecodeDatabaseCallOptions {
  readonly databaseLocals: readonly string[];
  readonly tables: readonly TableImport[];
  readonly operators?: readonly DrizzleOperatorImport[];
  readonly argsRoots?: readonly string[];
}

interface CallStep {
  readonly method: string;
  readonly receiver: NormNode;
  readonly args: readonly NormNode[];
}

interface TableTarget {
  readonly entities: readonly string[];
  readonly tier: DatabaseEffectTier;
}

function memberChain(node: NormNode): { root: string; path: readonly string[] } | null {
  if (node.kind === "Ident") return { root: Ident.name(node), path: [] };
  if (node.kind !== "Member" && node.kind !== "Index") return null;
  const parent = memberChain(memberObject(node));
  const member = memberName(node);
  return parent && member !== undefined
    ? { root: parent.root, path: [...parent.path, member] }
    : null;
}

/** The receiver of `a.b` or `a[k]`. */
function memberObject(node: NormNode & { readonly kind: "Member" | "Index" }): NormNode {
  return node.kind === "Member" ? Member.object(node) : Index.object(node);
}

/** The member name of `a.b` or `a["b"]`; undefined for a computed index. */
function memberName(node: NormNode & { readonly kind: "Member" | "Index" }): string | undefined {
  if (node.kind === "Member") return Member.name(node);
  const index = Index.index(node);
  return index.kind === "StrLit" ? StrLit.value(index) : undefined;
}

function callStep(node: NormNode): CallStep | null {
  if (!Call.is(node)) return null;
  const callee = Call.callee(node);
  if (callee.kind !== "Member") return null;
  return { method: Member.name(callee), receiver: Member.object(callee), args: Call.args(node) };
}

/** Builder steps in execution order, from `db.update` to `.where`. */
function callSteps(node: NormNode): readonly CallStep[] | null {
  const reversed: CallStep[] = [];
  let cursor = node;
  while (true) {
    const step = callStep(cursor);
    if (!step) break;
    reversed.push(step);
    cursor = step.receiver;
    if (!Call.is(cursor)) break;
  }
  if (reversed.length === 0) return null;
  return reversed.reverse();
}

function exactTable(node: NormNode, tables: readonly TableImport[]): string | null {
  if (node.kind === "Ident") return exactTableLocal(Ident.name(node), tables);
  if (node.kind !== "Member" && node.kind !== "Index") return null;
  const receiver = memberObject(node);
  if (receiver.kind !== "Ident") return null;
  const local = Ident.name(receiver);
  const exported = memberName(node);
  if (exported === undefined) return null;
  const matches = tables.filter((row) => row.local === local && row.exported === exported);
  return matches.length === 1 ? matches[0]!.entity : null;
}

function exactTableLocal(local: string, tables: readonly TableImport[]): string | null {
  const matches = tables.filter((row) => row.local === local && row.exported === undefined);
  return matches.length === 1 ? matches[0]!.entity : null;
}

function aliasedTableArgument(
  node: NormNode,
  options: DecodeDatabaseCallOptions,
): NormNode | undefined {
  if (!Call.is(node) || Call.argCount(node) !== 2) return undefined;
  const callee = Call.callee(node);
  if (callee.kind !== "Ident") return undefined;
  const matches = (options.operators ?? []).filter((row) => row.local === Ident.name(callee));
  if (matches.length !== 1 || matches[0]!.operator !== "alias") return undefined;
  const table = Call.arg(node, 0);
  const name = Call.arg(node, 1);
  return name?.kind === "StrLit" ? table : undefined;
}

function tableTarget(node: NormNode | undefined, options: DecodeDatabaseCallOptions): TableTarget {
  if (!node) return { entities: [], tier: "entity" };
  const exact = exactTable(node, options.tables);
  if (exact !== null) return { entities: [exact], tier: "exact" };

  const aliased = aliasedTableArgument(node, options);
  if (aliased !== undefined) return tableTarget(aliased, options);

  if (node.kind === "Cond") {
    const left = tableTarget(Cond.consequent(node), options);
    const right = tableTarget(Cond.alternate(node), options);
    if (left.entities.length > 0 && right.entities.length > 0) {
      return {
        entities: [...new Set([...left.entities, ...right.entities])].sort(),
        tier: "entity",
      };
    }
    return {
      entities: [],
      // A raw/subquery arm is envelope; an unresolved Ident arm stays entity.
      tier: left.tier === "envelope" || right.tier === "envelope" ? "envelope" : "entity",
    };
  }
  // Unfollowed bindings (parameter, runtime member) stay entity-tier. Raw SQL,
  // tagged templates, and unproven calls are envelope: the gate cannot read them.
  if (node.kind === "Ident" || node.kind === "Member" || node.kind === "Index") {
    return { entities: [], tier: "entity" };
  }
  return { entities: [], tier: "envelope" };
}

function objectFields(node: NormNode | undefined): readonly string[] | undefined {
  if (!node || node.kind !== "ObjectLit") return undefined;
  const fields: string[] = [];
  for (const child of ObjectLit.properties(node)) {
    // An object method names a field like a plain property.
    if (Prop.is(child)) fields.push(Prop.key(child));
    else if (MethodProp.is(child)) fields.push(MethodProp.key(child));
    else return undefined;
  }
  return fields.sort();
}

function literalRowCount(node: NormNode | undefined): number | undefined {
  if (node?.kind !== "ArrayLit") return undefined;
  const elements = ArrayLit.elements(node);
  return elements.some((child) => child.kind === "Spread") ? undefined : elements.length;
}

function effectsForTarget(
  kind: "reads" | "writes",
  target: TableTarget,
  fields?: readonly string[],
): readonly DecodedDatabaseEffect[] {
  if (target.entities.length === 0) {
    return [{ kind, subject: "db.*", tier: target.tier, ...(fields ? { fields } : {}) }];
  }
  return target.entities.map((entity) => ({
    kind,
    subject: entity,
    tier: target.tier,
    ...(fields ? { fields } : {}),
  }));
}

function isProvenSqlFreeExpression(node: NormNode, options: DecodeDatabaseCallOptions): boolean {
  if (node.kind === "TaggedTemplate") return false;
  if (node.kind === "Ident") {
    const local = Ident.name(node);
    return (
      (options.argsRoots ?? []).includes(local) ||
      options.tables.some((table) => table.local === local)
    );
  }
  if (node.kind === "Member") {
    const chain = memberChain(node);
    const object = Member.object(node);
    if (
      chain !== null &&
      ((options.argsRoots ?? []).includes(chain.root) ||
        exactTable(node, options.tables) !== null ||
        exactTable(object, options.tables) !== null)
    )
      return true;
    const aliased = aliasedTableArgument(object, options);
    return aliased !== undefined && isProvenSqlFreeExpression(object, options);
  }
  if (node.kind === "Index") {
    const chain = memberChain(node);
    return (
      chain !== null &&
      ((options.argsRoots ?? []).includes(chain.root) ||
        exactTable(node, options.tables) !== null ||
        exactTable(Index.object(node), options.tables) !== null)
    );
  }
  // A CollectionDecl is not a database expression; it falls to the `default` below (false).
  if (Call.is(node)) {
    const aliased = aliasedTableArgument(node, options);
    if (aliased !== undefined) return isProvenSqlFreeExpression(aliased, options);
    const callee = Call.callee(node);
    if (callee.kind !== "Ident") return false;
    const matches = (options.operators ?? []).filter(
      (binding) => binding.local === Ident.name(callee),
    );
    if (matches.length !== 1 || matches[0]!.operator === "sql") return false;
    return Call.args(node).every((child) => isProvenSqlFreeExpression(child, options));
  }
  switch (node.kind) {
    case "NumLit":
    case "StrLit":
    case "BoolLit":
    case "NullLit":
    case "Missing":
      return true;
    case "TemplateLit":
    case "Unary":
    case "Binary":
    case "Logical":
    case "Cond":
    case "ObjectLit":
    // A MethodProp is not listed (its FunctionExpr child was never proven SQL-free).
    case "Prop":
    case "ArrayLit":
    case "Spread":
      // Runtime-analysis walk: these kinds hold no type edge.
      return !someRuntimeChild(node, (child) => !isProvenSqlFreeExpression(child, options));
    default:
      return false;
  }
}

function isJoinMethod(method: string): boolean {
  return method.endsWith("Join") || method.endsWith("JoinLateral");
}

function expressionArguments(steps: readonly CallStep[]): readonly NormNode[] {
  return steps.flatMap((step, index) => {
    if (
      (index === 0 &&
        (step.method === "update" || step.method === "insert" || step.method === "delete")) ||
      step.method === "from" ||
      isJoinMethod(step.method)
    ) {
      return step.args.slice(1);
    }
    return step.args;
  });
}

function withRawSqlRead(
  effects: readonly DecodedDatabaseEffect[],
  steps: readonly CallStep[],
  options: DecodeDatabaseCallOptions,
): readonly DecodedDatabaseEffect[] {
  const raw = expressionArguments(steps).some(
    (argument) => !isProvenSqlFreeExpression(argument, options),
  );
  if (!raw) return effects;
  return [
    ...effects.filter((effect) => !(effect.kind === "reads" && effect.subject === "db.*")),
    { kind: "reads", subject: "db.*", tier: "envelope" },
  ];
}

/**
 * Decode one complete Drizzle call/builder expression. `null` means the node is
 * not rooted at a supplied database capability; a rooted but unknown table is
 * returned as `db.*`, never as `null`.
 */
export function decodeDatabaseCall(
  node: NormNode,
  options: DecodeDatabaseCallOptions,
): DecodedDatabaseCall | null {
  const databaseLocals = new Set(options.databaseLocals);

  // Relational spelling: db.query.tasks.findMany(...).
  if (Call.is(node)) {
    const chain = memberChain(Call.callee(node));
    if (
      chain &&
      databaseLocals.has(chain.root) &&
      chain.path[0] === "query" &&
      chain.path.length >= 3
    ) {
      // `query.<name>` uses the generated schema's export spelling, not a
      // source file's import-local spelling. Step 4 deliberately carries only
      // local table bindings; step 5 owns the relation/export roster. Until
      // that roster exists, every relational query is database-wide. This also
      // covers a dynamic or spread-built config whose `with` traversal cannot
      // be proven absent from syntax.
      return {
        operation: "select",
        effects: [{ kind: "reads", subject: "db.*", tier: "entity" }],
      };
    }
  }

  const steps = callSteps(node);
  if (!steps || steps.length === 0) return null;
  const root = memberChain(steps[0]!.receiver);
  if (!root || root.path.length !== 0 || !databaseLocals.has(root.root)) return null;

  const prefix = steps[0]!.method === "with" ? steps[0] : undefined;
  const first = steps[prefix ? 1 : 0];
  if (first === undefined) return null;
  // CTE execution is accepted only after the runtime proves a read-only CTE.
  // An opaque CTE value contributes conservative reads, never zero reach.
  const withCteReads = (
    effects: readonly DecodedDatabaseEffect[],
  ): readonly DecodedDatabaseEffect[] =>
    prefix
      ? [
          ...effects.filter((effect) => !(effect.kind === "reads" && effect.subject === "db.*")),
          { kind: "reads", subject: "db.*", tier: "envelope" },
        ]
      : effects;
  if (first.method === "execute") {
    return {
      operation: "execute",
      effects: [
        { kind: "reads", subject: "db.*", tier: "envelope" },
        { kind: "writes", subject: "db.*", tier: "envelope" },
      ],
    };
  }

  if (first.method === "update" || first.method === "insert" || first.method === "delete") {
    const target = tableTarget(first.args[0], options);
    const set = steps.find((step) => step.method === "set" || step.method === "values");
    // An upsert's conflict branch writes the union of inserted and update-set
    // fields. Without a field-expression lattice, entity-wide is the sound
    // bound; retaining only `.values(...)` silently omits the conflict write.
    const fields = steps.some((step) => step.method === "onConflictDoUpdate")
      ? undefined
      : objectFields(set?.args[0]);
    const reads = steps
      .filter((step) => step.method === "from" || isJoinMethod(step.method))
      .flatMap((step) => effectsForTarget("reads", tableTarget(step.args[0], options)));
    if (steps.some((step) => step.method === "returning"))
      reads.push(...effectsForTarget("reads", target));
    const literalInsertRows =
      first.method === "insert" && set?.method === "values"
        ? literalRowCount(set.args[0])
        : undefined;
    return {
      operation: first.method,
      effects: withCteReads(
        withRawSqlRead([...effectsForTarget("writes", target, fields), ...reads], steps, options),
      ),
      ...(literalInsertRows === undefined ? {} : { literalInsertRows }),
    };
  }

  if (["select", "selectDistinct", "selectDistinctOn"].includes(first.method)) {
    const from = steps.find((step) => step.method === "from");
    const targets = [from, ...steps.filter((step) => isJoinMethod(step.method))]
      .filter((step): step is CallStep => step !== undefined)
      .flatMap((step) => effectsForTarget("reads", tableTarget(step.args[0], options)));
    return {
      operation: "select",
      effects: withCteReads(
        withRawSqlRead(
          targets.length > 0 ? targets : [{ kind: "reads", subject: "db.*", tier: "entity" }],
          steps,
          options,
        ),
      ),
    };
  }

  return null;
}
