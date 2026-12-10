/**
 * The authored site rows of interpreted units, found from the evaluator's exact occurrence
 * (`RelaxedSourceOccurrence`): its `root` names the unit whose code ran, its path is that unit's
 * row `occurrencePath`. Runtime observation (`page-observation.ts`, only with
 * `execution.runtimeTracking` on) and interpreted attachment registration
 * (`interpreted-attachment-registry.ts`, only with `execution.attachmentHooks` on) both read it;
 * interpreter state origins never do.
 *
 * Units are immutable, so each index is built once per unit and never goes stale. A unit root is
 * known once a record view holding it was indexed (`indexOccurrenceUnits`).
 */
import type { RelaxedSourceOccurrence } from "@karst/nf-interpreter/evaluator";
import type { DecodedNfUnitV1 } from "@karst/nf-core";
import type { AuthoredSiteRef, AuthoredSiteRosterRow } from "@karst/atlas";

export type ElementRow = Extract<AuthoredSiteRosterRow, { readonly kind: "element" }>;
type Unit = DecodedNfUnitV1["unit"];

/** One unit's element rows by occurrence path, by site and by element, and its module declarations' rows. */
export interface UnitRows {
  readonly byPath: ReadonlyMap<string, ElementRow>;
  readonly bySite: ReadonlyMap<string, ElementRow>;
  /** By `elementKeyOf`. */
  readonly byElement: ReadonlyMap<string, ElementRow>;
  /** The declaration row of each module-level local name. */
  readonly byDeclaration: ReadonlyMap<string, AuthoredSiteRef>;
}

/** A row and the module whose record holds it. */
export interface OccurrenceRow {
  readonly row: ElementRow;
  readonly modulePath: string;
}

const pathKey = (path: readonly number[]): string => path.join(".");
const UNIT_ROWS = new WeakMap<object, UnitRows>();
/** A record view's module root (`project.files[].module`) → its path and unit, for every indexed view. */
const ROOT_UNITS = new WeakMap<object, { readonly modulePath: string; readonly unit: Unit }>();
/** Occurrence → its row and module (null: the unit has no row there). */
const OWN_ROWS = new WeakMap<RelaxedSourceOccurrence, OccurrenceRow | null>();

function containerKey(ref: AuthoredSiteRef): string {
  const container = ref.container;
  if (container.kind === "module") return `module\0${container.modulePath}`;
  const declaration = container.declaration;
  return declaration.scope === "module"
    ? `decl\0${declaration.modulePath}\0${declaration.localName}`
    : `decl\0${declaration.modulePath}\0${declaration.componentName}\0${declaration.localName}`;
}
/** One key per authored site: its container and site id. */
export const siteKey = (ref: AuthoredSiteRef): string => `${containerKey(ref)}\0${ref.siteId}`;

/**
 * One key per element of a top-level statement: its container and its path below that statement
 * (the whole path in a module container). Site ids are positions in their container's source, so a
 * statement whose client NF is unchanged keeps this key across units where its ids move: a server
 * function body inside it grew, or its statement moved in the module.
 */
function elementKey(row: ElementRow): string {
  const steps = row.occurrencePath.map((step) => step.index);
  return `${containerKey(row.ref)}\0${pathKey(row.ref.container.kind === "module" ? steps : steps.slice(1))}`;
}
/** Each indexed row's {@link elementKey}. */
const ELEMENT_KEYS = new WeakMap<ElementRow, string>();
/** `row`'s {@link elementKey}, kept from indexing its unit. */
export const elementKeyOf = (row: ElementRow): string => ELEMENT_KEYS.get(row) ?? elementKey(row);

/** The row index of `unit`, built on first use. */
export function unitRowsOf(unit: Unit): UnitRows {
  let rows = UNIT_ROWS.get(unit);
  if (rows === undefined) {
    const byPath = new Map<string, ElementRow>();
    const bySite = new Map<string, ElementRow>();
    const byElement = new Map<string, ElementRow>();
    const byDeclaration = new Map<string, AuthoredSiteRef>();
    for (const row of unit.sites) {
      if (row.kind === "declaration") {
        for (const declaration of row.declarations)
          if (declaration.scope === "module") byDeclaration.set(declaration.localName, row.ref);
        continue;
      }
      if (row.kind !== "element") continue;
      byPath.set(pathKey(row.occurrencePath.map((step) => step.index)), row);
      bySite.set(siteKey(row.ref), row);
      const key = elementKey(row);
      ELEMENT_KEYS.set(row, key);
      byElement.set(key, row);
    }
    UNIT_ROWS.set(unit, (rows = { byPath, bySite, byElement, byDeclaration }));
  }
  return rows;
}

/** Make the module roots of a record's units (path → the unit as the record holds it) known. */
export function indexOccurrenceUnits(units: ReadonlyMap<string, DecodedNfUnitV1>): void {
  for (const [modulePath, decoded] of units) {
    if (!ROOT_UNITS.has(decoded.node))
      ROOT_UNITS.set(decoded.node, Object.freeze({ modulePath, unit: decoded.unit }));
  }
}

/**
 * The row an occurrence names: the row at its path in the unit whose root it was evaluated from. A
 * retained closure of an unchanged declaration evaluates its predecessor's root, so it reads its
 * predecessor's unit. A successor unit built as a delta over an unchanged module shares its
 * predecessor's root, which keeps naming the first unit indexed with it, though the successor's
 * site ids may have moved (a server function body grew). Either way the row may carry another
 * unit's site ids: the reader finds the running record's row for the same element (`elementKeyOf`).
 */
export function occurrenceRowOf(occurrence: RelaxedSourceOccurrence): OccurrenceRow | null {
  const known = OWN_ROWS.get(occurrence);
  if (known !== undefined) return known;
  const owner = ROOT_UNITS.get(occurrence.root);
  // A root no indexed view holds: unproven, and not remembered (its view may be indexed later).
  if (owner === undefined || owner.modulePath !== occurrence.modulePath) return null;
  const row = unitRowsOf(owner.unit).byPath.get(pathKey(occurrence.path));
  const own = row === undefined ? null : Object.freeze({ row, modulePath: owner.modulePath });
  OWN_ROWS.set(occurrence, own);
  return own;
}
