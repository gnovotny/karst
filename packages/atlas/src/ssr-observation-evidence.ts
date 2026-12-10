/**
 * Server-rendered observation evidence of compiled SSR. Contracts and codecs only: the SSR render
 * emits the carrier and the tables, the gateway writes the document blocks, and the browser strips
 * and adopts them; the client runtime owns the client side of the hydration claim.
 *
 * Problem: a never-hydrated server `<h3>` has no client registration, and an element path does not
 * survive HTML parsing (a `<tr>` gains a parser-inserted `<tbody>`, a stray `<p>` is
 * foster-parented out of its `<table>`). Example: `App` renders
 * `<InfoCard title="Orders" />` and `<InfoCard title="Customers" />`. Each server `<h3>` carries a
 * temporary attribute, `data-tro="<attempt>.4"` and `data-tro="<attempt>.6"`. The attempt's table
 * maps row 4 to `InfoCard`'s `<h3>` site under instance 1 (used at `App` `s4`) and row 6 to the same
 * site under instance 2 (used at `App` `s5`). Delivery applies the HTML, binds each attributed node
 * to its row and removes the attribute.
 *
 * Carrier. {@link SSR_EVIDENCE_ATTRIBUTE_V1} on every authored intrinsic of the SSR projection,
 * value `<attempt>.<row>`. It is a static SSR hole (bound once per authored body, never a call in
 * the attribute), so Frames adds no live-attribute marker. The browser projection carries none.
 *
 * Reserved names. `data-tro` and `data-tro-table` ({@link SSR_EVIDENCE_RESERVED_ATTRIBUTES_V1})
 * belong to this carrier. An authored intrinsic that names either (in any letter case, in either
 * projection, with tracking on or off, so the setting never changes admission) is refused at
 * compile time with KST_RESERVED_ATTRIBUTE ({@link ssrEvidenceReservedAttributeDiagnosticV1}; the compiler raises it).
 * The browser reads only gateway-written blocks ({@link isSsrEvidenceBlockV1}): a
 * `<script type="application/json" data-tro-table>` with an empty attribute value that is a direct
 * child of `<body>`. The gateway writes each block there, outside the app mount (before the mount
 * for the shell, before each chunk's html after it). Authored output is inside the mount, and a
 * client portal mounts inside its own wrapper element, so an authored lookalike is never read and
 * cannot end the attempt.
 *
 * Attempts and the server instance namespace. An attempt is one render whose HTML a browser
 * applies: a bootstrap document (`attempt` = its `pba1_…` bootstrap attempt id, the grant's
 * `attemptId`) or one region delivery (`attempt` = its `deliveryId`). Rows, instances, sites and
 * containers are numbered per attempt, from 0, in carriage order; a server instance is the pair
 * (attempt, number) and is never presumed equal to a browser instance or to an instance of
 * another attempt. Fresh attempt ids keep a re-rendered region's HTML distinct from its
 * predecessor's, so Frames never skips it as identical and leaves predecessor rows attached.
 * Rows carry no basis: they name project source in the carrier's project basis (the grant's
 * release `versionId`, or the delivery open's `versionId`). Programs are interpreted and
 * interpreted SSR is deferred, so no server row names a program basis.
 *
 * Table. A table carries only entries new since the attempt's previous table, with the attempt's
 * counts before it in `offset`; a lost, repeated or reordered table therefore fails instead of
 * renumbering rows. Shared definitions are dictionaries: `containers` (a module or declaration),
 * `sites` (`[kind, container, siteId]`, a full `AuthoredSiteRef`), `instances`
 * (`[component, mount, parent]`: its own use site, or its mount kind without a proven one) and
 * `rows` (`[site, instance]`, row number = position).
 * An instance reference is a number, `null` (rows: module scope, no instance; instances: the root,
 * no parent) or `"unavailable"` (not known: resolves with use path end `use-unavailable`).
 * A row's site is an `intrinsic`, or a `component-use` when package output resolves to its use.
 *
 * Delivery. A bootstrap `shell` or `chunk` frame and a region `record-envelope` carry an optional
 * `observation` field: the table whose rows that frame's HTML first names. Bootstrap tables are
 * written into the document as a {@link SSR_EVIDENCE_BLOCK_SELECTOR_V1} block before the HTML they
 * index ({@link encodeSsrEvidenceBlockV1}); an envelope's table is installed before its native
 * record is applied, and the delivery transcript hash covers it with the envelope.
 *
 * Two levels of failure. Carriage: frame decoders own the field with
 * {@link ownSsrEvidenceCarriedV1}, which requires a plain JSON object nested at most eight deep and
 * at most {@link SSR_EVIDENCE_BOUNDS_V1}`.tableBytes`; anything else fails the frame like any other
 * malformed field (KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY `shape` on a region delivery; on the bootstrap answer a coded
 * `UiBootstrapFrameErrorV1`, KST_SSR_BOOTSTRAP_UNAVAILABLE `invalid-host-answer`). The producer is Karst code, so such
 * a value is a host defect, not tracking data. Table: everything else (keys, tuples, attempt,
 * offsets, indices, duplicates, bounds) is checked where rows are used, by
 * {@link SsrEvidenceAttemptV1}, and downgrades: evidence is authoring metadata and changes no
 * execution result, so a refused table (KST_SSR_EVIDENCE_MALFORMED) does not refuse its frame, halt the
 * document or delay first paint. The attempt keeps the rows it accepted before the refusal and
 * accepts no later table; a node whose row was not accepted resolves `unavailable`
 * `evidence-unavailable` (KST_SOURCE_OCCURRENCE_UNAVAILABLE). Nothing is guessed from a partial table.
 *
 * Rows and instances. A row's instance is the instance whose authored body lexically contains the
 * row's site, not the instance it renders under: a child passed to `<Panel>` from `App` names
 * `App`'s instance (a passed child keeps its own origin). The SSR render's body-entry capture follows
 * this: the attribute value is bound at the top of the enclosing authored body, under that body's
 * instance, wherever the element is later inserted.
 *
 * Hydration handoff. When hydration claims a server node, the client registration's occurrence
 * must equal the server row's ({@link ssrHydrationClaimV1}); the node's one record then flips owner
 * from server to client in place, with no moment of two active registrations, and the server row
 * retires. A hydrated slot's use path continues above the slot root through the server render:
 * the server row of the claimed slot root names the slot component's server instance `s`
 * (attempt, n), whose use must equal the client slot instance's use (else the path ends
 * `use-unavailable`); the client slot instance takes `s`'s parent as its parent, and `s` retires.
 * A slot root without an accepted row gives the client slot instance no parent: its path ends
 * `use-unavailable`. A mismatch leaves the node `unavailable` `claim-mismatch` (KST_SOURCE_OCCURRENCE_UNAVAILABLE); neither side is
 * chosen. A node that hydration replaces instead of claiming retires its server row with the
 * node. A server instance is listed while a server-owned node holds one of its rows or one of its
 * descendant instances is listed; once hydrated, the client instance of that use is the one listed.
 * Server-only nodes keep their rows until their region retires (a later attempt replaces the node,
 * or a removal disposes it); a node retained by a Frames morph adopts the row its new HTML names.
 *
 * Epoch-free cached region artifacts carry no evidence. Their bytes are reused under
 * fresh delivery ids, so an index minted at render time would name a stale attempt, and rewriting
 * it at admit changes the payload digest a prefetching browser already holds. A cacheable render
 * therefore runs without an evidence recorder: no attribute, no table, and its fresh nodes, which
 * have no registration and no row, resolve `unavailable` `unregistered-node`. Prefetch is unbuilt; it may later key evidence by an
 * artifact-scoped attempt.
 *
 * Index idempotency and deferred uses. The contract expresses the proposed
 * fix without new fields: an authored body captures its server instance at entry; instances are
 * memoized per attempt by `(parent instance, use site, ordinal)` and rows by `(instance, element
 * site, ordinal)`, so a body re-run by a Frames sweep reuses its numbers, writes byte-identical
 * attributes and adds no table entries, and a use resolved after the shell names the captured
 * parent instance (possibly from an earlier table) instead of `"unavailable"`.
 */
import {
  authoredSiteRefKey,
  validateAuthoredSiteRef,
  type AuthoredSiteContainer,
  type AuthoredSiteRef,
} from "./authored-site-roster";
import { exactKeys, ownArray, ownRecord, RevisionManifestError } from "./own-walk";
import {
  INSTANCE_MOUNTS_V1,
  SOURCE_OCCURRENCE_KINDS_V1,
  pageObservationDiagnosticV1,
  type InstanceMountV1,
  type PageObservationDiagnosticV1,
  type SourceOccurrenceKindV1,
} from "./page-observation";
import type { AuthoredDeclarationRef } from "./project-correspondence";

/** The temporary per-element index attribute; removed when delivery applies the HTML. */
export const SSR_EVIDENCE_ATTRIBUTE_V1 = "data-tro";
/** The document data block that carries one bootstrap table. */
export const SSR_EVIDENCE_BLOCK_SELECTOR_V1 = "script[type='application/json'][data-tro-table]";
/** Attribute names authored source may not use (KST_RESERVED_ATTRIBUTE); compared without letter case. */
export const SSR_EVIDENCE_RESERVED_ATTRIBUTES_V1 = Object.freeze([
  "data-tro",
  "data-tro-table",
] as const);
export type SsrEvidenceReservedAttributeV1 = (typeof SSR_EVIDENCE_RESERVED_ATTRIBUTES_V1)[number];

/** The reserved name an authored attribute name spells, if any. */
export function ssrEvidenceReservedAttributeV1(
  name: string,
): SsrEvidenceReservedAttributeV1 | undefined {
  const lower = name.toLowerCase();
  return SSR_EVIDENCE_RESERVED_ATTRIBUTES_V1.find((reserved) => reserved === lower);
}

/** A spread key that would write a reserved evidence attribute (`data-tro`, `attr:DATA-TRO`, …). */
const reservedSpreadKey = (key: string | symbol): boolean =>
  typeof key === "string" &&
  ssrEvidenceReservedAttributeV1(key.slice(key.indexOf(":") + 1)) !== undefined;

/**
 * An intrinsic spread's props without the reserved evidence attributes, through Solid's `omit`
 * (a view, so reactive props stay reactive): KST_RESERVED_ATTRIBUTE refuses literal attributes at compile time,
 * and evidence must also win over a spread that names one.
 */
export function withoutSsrEvidenceAttributesV1<T>(
  props: T,
  omit: (props: object, hidden: (key: string | symbol) => boolean) => unknown,
): T {
  return props === null || typeof props !== "object"
    ? props
    : (omit(props, reservedSpreadKey) as T);
}

/** KST_RESERVED_ATTRIBUTE: an authored intrinsic names a reserved evidence attribute (raised at compile time). */
export function ssrEvidenceReservedAttributeDiagnosticV1(
  name: SsrEvidenceReservedAttributeV1,
): PageObservationDiagnosticV1 {
  return pageObservationDiagnosticV1({ code: "KST_RESERVED_ATTRIBUTE", params: { name } });
}

/** The parts of a DOM element {@link isSsrEvidenceBlockV1} reads. */
export interface SsrEvidenceBlockNodeV1 {
  readonly localName: string;
  readonly parentNode: unknown;
  getAttribute(name: string): string | null;
}

/**
 * Whether `node` is a gateway-written evidence block: a `<script>` with `type` exactly
 * `application/json` and an empty `data-tro-table` attribute, whose parent is `body` itself. A
 * lookalike anywhere else (inside the app mount, in a portal wrapper, in `<head>`) is not read.
 */
export function isSsrEvidenceBlockV1(node: SsrEvidenceBlockNodeV1, body: unknown): boolean {
  return (
    node.localName === "script" &&
    node.parentNode === body &&
    node.getAttribute("type") === "application/json" &&
    node.getAttribute("data-tro-table") === ""
  );
}

/**
 * Per-attempt count bounds and the per-table byte bound (UTF-8 length of the table's JSON). The
 * baseline page (ui-demo Tasks: 390 elements, 338 project component calls) uses well under 1%.
 */
export const SSR_EVIDENCE_BOUNDS_V1 = Object.freeze({
  tableBytes: 1024 * 1024,
  rows: 65_536,
  instances: 65_536,
  sites: 16_384,
  containers: 4_096,
});

/** Nesting a frame decoder admits for the carried value; a well-formed table nests four deep. */
const CARRIED_DEPTH = 8;
/** A bootstrap attempt id (`pba1_…`) or a delivery id; never contains the key separator `.`. */
const ATTEMPT = /^[A-Za-z0-9_-]{1,64}$/u;
const ROW_NUMBER = /^(?:0|[1-9][0-9]{0,5})$/u;

// ---------------------------------------------------------------------------------------------
// Records

/** A number within the attempt, `null` (no instance / no parent) or `"unavailable"` (not known). */
export type SsrEvidenceInstanceRefV1 = number | null | "unavailable";
/** `[kind, container, siteId]`: one authored occurrence; `container` indexes the attempt's containers. */
export type SsrEvidenceSiteV1 = readonly [
  kind: SourceOccurrenceKindV1,
  container: number,
  siteId: string,
];
/**
 * `[component, mount, parent]`: `component` a declaration container; `mount` the component-use site
 * of its own written use, or, with no proven use site, its mount kind (`MountedInstanceV1.mount`):
 * `"use"` for an own use whose row is not proven, `"route"`, `"entry"` or `"other"`; `parent` an
 * earlier instance of the attempt.
 */
export type SsrEvidenceInstanceV1 = readonly [
  component: number,
  mount: number | InstanceMountV1,
  parent: SsrEvidenceInstanceRefV1,
];
/**
 * `[site, instance]`: the node's occurrence and the instance whose authored body lexically contains
 * that site (a passed child names its author's instance, not the wrapper's).
 */
export type SsrEvidenceRowV1 = readonly [site: number, instance: SsrEvidenceInstanceRefV1];

/** The attempt's dictionary sizes before this table. */
export interface SsrEvidenceOffsetV1 {
  readonly rows: number;
  readonly instances: number;
  readonly sites: number;
  readonly containers: number;
}

export interface SsrEvidenceTableV1 {
  readonly attempt: string;
  readonly offset: SsrEvidenceOffsetV1;
  readonly containers: readonly AuthoredSiteContainer[];
  readonly sites: readonly SsrEvidenceSiteV1[];
  readonly instances: readonly SsrEvidenceInstanceV1[];
  readonly rows: readonly SsrEvidenceRowV1[];
}

/** One authored occurrence named by evidence; its basis is the carrier's project basis. */
export interface SsrEvidenceOccurrenceV1 {
  readonly kind: SourceOccurrenceKindV1;
  readonly site: AuthoredSiteRef;
}

/** A server instance of the attempt, its references resolved; `use` is null without a proven use site. */
export interface SsrEvidenceInstanceRecordV1 {
  readonly component: AuthoredDeclarationRef;
  readonly use: SsrEvidenceOccurrenceV1 | null;
  readonly parent: SsrEvidenceInstanceRefV1;
  readonly mount: InstanceMountV1;
}

/** A row, its references resolved. */
export interface SsrEvidenceRowRecordV1 {
  readonly occurrence: SsrEvidenceOccurrenceV1;
  readonly instance: SsrEvidenceInstanceRefV1;
}

/** Use path of a row's instance, innermost first, as `UsePathV1` without bases. */
export interface SsrEvidenceUsePathV1 {
  readonly links: readonly SsrEvidenceOccurrenceV1[];
  readonly end: "use-unavailable" | null;
}

// ---------------------------------------------------------------------------------------------
// Frame carriage

export type SsrEvidenceJsonV1 =
  | null
  | boolean
  | number
  | string
  | readonly SsrEvidenceJsonV1[]
  | { readonly [key: string]: SsrEvidenceJsonV1 };
/** The `observation` field as a frame decoder owns it: bounded plain JSON, not yet a table. */
export type SsrEvidenceCarriedV1 = { readonly [key: string]: SsrEvidenceJsonV1 };

/** A carried `observation` value that fails its frame; `field` is the structural path. */
export class SsrEvidenceCarriageErrorV1 extends TypeError {
  constructor(readonly field: string) {
    super(`ssr evidence carriage is malformed at ${field}`);
    this.name = "SsrEvidenceCarriageErrorV1";
  }
}

function carriage(at: string): never {
  throw new SsrEvidenceCarriageErrorV1(at);
}

function ownJson(value: unknown, at: string, depth: number): SsrEvidenceJsonV1 {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : carriage(at);
  if (depth >= CARRIED_DEPTH) carriage(`${at} (depth)`);
  if (Array.isArray(value)) {
    return Object.freeze(
      structural(at, carriage, () =>
        ownArray(value, at, (item, index) => ownJson(item, `${at}[${index}]`, depth + 1)),
      ),
    );
  }
  const row = structural(at, carriage, () => ownRecord(value, at));
  for (const key of Object.keys(row)) row[key] = ownJson(row[key], `${at}.${key}`, depth + 1);
  return Object.freeze(row) as SsrEvidenceCarriedV1;
}

/**
 * Own a frame's `observation` value: a plain JSON object nested at most eight deep, at most
 * `tableBytes` as JSON, frozen, key order kept (the delivery transcript hashes it as received).
 * Throws {@link SsrEvidenceCarriageErrorV1} on anything else, which fails the frame; table
 * semantics are not checked here ({@link SsrEvidenceAttemptV1.accept}).
 */
export function ownSsrEvidenceCarriedV1(value: unknown, at: string): SsrEvidenceCarriedV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) carriage(at);
  const owned = ownJson(value, at, 0) as SsrEvidenceCarriedV1;
  if (utf8Length(JSON.stringify(owned)) > SSR_EVIDENCE_BOUNDS_V1.tableBytes)
    carriage(`${at} (size)`);
  return owned;
}

/**
 * Run an own-walk step and report its structural refusal at `at` (the path the caller passed),
 * never the walker's message; any other error is rethrown as is.
 */
function structural<T>(at: string, refuse: (at: string) => never, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof RevisionManifestError) refuse(at);
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Errors

/** Malformed evidence (KST_SSR_EVIDENCE_MALFORMED): the consumer downgrades the attempt; the delivery continues. */
export class SsrEvidenceErrorV1 extends Error {
  readonly code = "KST_SSR_EVIDENCE_MALFORMED" as const;
  readonly fault = "system" as const;
  readonly diagnostic: PageObservationDiagnosticV1;
  constructor(readonly field: string) {
    const diagnostic = pageObservationDiagnosticV1({
      code: "KST_SSR_EVIDENCE_MALFORMED",
      params: { field },
    });
    super(diagnostic.message);
    this.name = "SsrEvidenceErrorV1";
    this.diagnostic = diagnostic;
  }
}

function malformed(at: string): never {
  throw new SsrEvidenceErrorV1(at);
}

function exact(value: unknown, required: readonly string[], at: string): Record<string, unknown> {
  return structural(at, malformed, () => {
    const record = ownRecord(value, at);
    exactKeys(record, required, [], at);
    return record;
  });
}

function list<T>(value: unknown, at: string, own: (item: unknown, position: number) => T): T[] {
  const items = structural(at, malformed, () => ownArray(value, at, (item) => item));
  return items.map(own);
}

function tuple(value: unknown, length: number, at: string): unknown[] {
  const items = list(value, at, (item) => item);
  if (items.length !== length) malformed(at);
  return items;
}

function index(value: unknown, length: number, at: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < length
    ? (value as number)
    : malformed(at);
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

// ---------------------------------------------------------------------------------------------
// Attempt

/** `<attempt>.<row>` → its parts; undefined for any other spelling. */
export function parseSsrEvidenceKeyV1(
  value: string,
): { readonly attempt: string; readonly row: number } | undefined {
  const dot = value.lastIndexOf(".");
  const attempt = value.slice(0, dot);
  const row = value.slice(dot + 1);
  if (dot < 0 || !ATTEMPT.test(attempt) || !ROW_NUMBER.test(row)) return undefined;
  return Object.freeze({ attempt, row: Number(row) });
}

/** The attribute value of row `row` of `attempt`. */
export function ssrEvidenceKeyV1(attempt: string, row: number): string {
  return `${attempt}.${row}`;
}

/**
 * The evidence of one attempt, as its consumer holds it: constructed with the attempt the carrier
 * grants (the bootstrap grant's `attemptId`, a delivery open's `deliveryId`), it accepts that
 * attempt's tables in carriage order and nothing else.
 *
 * {@link accept} checks a table whole before any of it is kept: closed keys and tuple lengths, the
 * granted attempt, `offset` equal to the counts so far, every index inside the attempt's
 * dictionaries (an instance's parent strictly earlier), no container or site twice in the attempt,
 * a declaration as each instance's component, a component use or a mount kind as each instance's
 * mount, the byte
 * and count bounds and canonical site references. A refusal throws {@link SsrEvidenceErrorV1} and
 * ends the attempt: rows accepted earlier stay, later tables are refused.
 */
export class SsrEvidenceAttemptV1 {
  readonly attempt: string;
  readonly #containers: AuthoredSiteContainer[] = [];
  readonly #sites: SsrEvidenceOccurrenceV1[] = [];
  readonly #keys = new Set<string>();
  readonly #instances: SsrEvidenceInstanceRecordV1[] = [];
  readonly #rows: SsrEvidenceRowRecordV1[] = [];
  #refused: SsrEvidenceErrorV1 | undefined;

  constructor(attempt: string) {
    if (!ATTEMPT.test(attempt)) throw new TypeError("ssr evidence attempt is invalid");
    this.attempt = attempt;
  }

  /** The refusal that ended the attempt, if any. */
  get refusal(): SsrEvidenceErrorV1 | undefined {
    return this.#refused;
  }
  get rowCount(): number {
    return this.#rows.length;
  }

  /** Decode and keep one table (a frame's owned `observation`, or a parsed block). */
  accept(value: unknown): SsrEvidenceTableV1 {
    if (this.#refused !== undefined) malformed("attempt (refused earlier)");
    try {
      return this.#accept(value);
    } catch (error) {
      // Structural refusals arrive as SsrEvidenceErrorV1 with their path; anything else is a defect.
      if (error instanceof SsrEvidenceErrorV1) this.#refused = error;
      throw error;
    }
  }

  /** Decode one document block's text ({@link encodeSsrEvidenceBlockV1}) and keep its table. */
  acceptBlock(text: string): SsrEvidenceTableV1 {
    if (this.#refused !== undefined) malformed("attempt (refused earlier)");
    let value: unknown;
    try {
      if (utf8Length(text) > SSR_EVIDENCE_BOUNDS_V1.tableBytes) malformed("table (size)");
      value = JSON.parse(text);
    } catch (error) {
      this.#refused =
        error instanceof SsrEvidenceErrorV1 ? error : new SsrEvidenceErrorV1("table (JSON)");
      throw this.#refused;
    }
    return this.accept(value);
  }

  /** The row an attribute value names; undefined unless it is an accepted row of this attempt. */
  row(key: string): SsrEvidenceRowRecordV1 | undefined {
    const parsed = parseSsrEvidenceKeyV1(key);
    return parsed === undefined || parsed.attempt !== this.attempt
      ? undefined
      : this.#rows[parsed.row];
  }

  /** Server instance `instance` of this attempt; undefined when not accepted. */
  instance(instance: number): SsrEvidenceInstanceRecordV1 | undefined {
    return this.#instances[instance];
  }

  /**
   * The use path from an instance reference to its root, innermost first; it ends
   * `use-unavailable` at an own use whose row is not proven.
   */
  usePath(instance: SsrEvidenceInstanceRefV1): SsrEvidenceUsePathV1 {
    const links: SsrEvidenceOccurrenceV1[] = [];
    let at = instance;
    while (typeof at === "number") {
      const record = this.#instances[at];
      if (record === undefined) throw new RangeError(`ssr evidence has no instance ${at}`);
      if (record.use !== null) links.push(record.use);
      else if (record.mount === "use") break;
      at = record.parent;
    }
    return Object.freeze({
      links: Object.freeze(links),
      end: at === null ? null : "use-unavailable",
    });
  }

  #accept(value: unknown): SsrEvidenceTableV1 {
    let text: string | undefined;
    try {
      text = JSON.stringify(value);
    } catch {
      malformed("table (JSON)");
    }
    if (text === undefined || utf8Length(text) > SSR_EVIDENCE_BOUNDS_V1.tableBytes)
      malformed("table (size)");
    const row = exact(
      value,
      ["attempt", "offset", "containers", "sites", "instances", "rows"],
      "table",
    );
    if (row.attempt !== this.attempt) malformed("table.attempt");
    const offset = exact(row.offset, ["rows", "instances", "sites", "containers"], "table.offset");
    const counts = {
      rows: this.#rows.length,
      instances: this.#instances.length,
      sites: this.#sites.length,
      containers: this.#containers.length,
    };
    for (const name of ["rows", "instances", "sites", "containers"] as const) {
      if (offset[name] !== counts[name]) malformed(`table.offset.${name}`);
    }
    const keys = new Set<string>();
    const fresh = (key: string, at: string): void => {
      if (this.#keys.has(key) || keys.has(key)) malformed(at);
      keys.add(key);
    };

    const containers = list(row.containers, "table.containers", (item, position) => {
      const at = `table.containers[${position}]`;
      const container = siteOf(item, "s0", at).container;
      fresh(`c\0${authoredSiteRefKey({ container, siteId: "s0" })}`, at);
      return container;
    });
    const allContainers = [...this.#containers, ...containers];
    if (allContainers.length > SSR_EVIDENCE_BOUNDS_V1.containers)
      malformed("table.containers (bound)");

    const sitesWire: SsrEvidenceSiteV1[] = [];
    const sites = list(row.sites, "table.sites", (item, position) => {
      const at = `table.sites[${position}]`;
      const [kind, container, siteId] = tuple(item, 3, at);
      if (!(SOURCE_OCCURRENCE_KINDS_V1 as readonly unknown[]).includes(kind)) malformed(`${at}[0]`);
      const containerAt = index(container, allContainers.length, `${at}[1]`);
      const site = siteOf(allContainers[containerAt], siteId, `${at}[2]`);
      fresh(`s\0${authoredSiteRefKey(site)}`, at);
      sitesWire.push(
        Object.freeze([kind as SourceOccurrenceKindV1, containerAt, site.siteId] as const),
      );
      return Object.freeze({ kind: kind as SourceOccurrenceKindV1, site });
    });
    const allSites = [...this.#sites, ...sites];
    if (allSites.length > SSR_EVIDENCE_BOUNDS_V1.sites) malformed("table.sites (bound)");

    const instancesWire: SsrEvidenceInstanceV1[] = [];
    const instances = list(row.instances, "table.instances", (item, position) => {
      const at = `table.instances[${position}]`;
      const [component, mount, parent] = tuple(item, 3, at);
      const declaration = allContainers[index(component, allContainers.length, `${at}[0]`)]!;
      if (declaration.kind !== "declaration") malformed(`${at}[0]`);
      const kind = (INSTANCE_MOUNTS_V1 as readonly unknown[]).includes(mount)
        ? (mount as InstanceMountV1)
        : undefined;
      const useAt = kind !== undefined ? null : index(mount, allSites.length, `${at}[1]`);
      if (useAt !== null && allSites[useAt]!.kind !== "component-use") malformed(`${at}[1]`);
      const parentRef = instanceRef(parent, counts.instances + position, `${at}[2]`);
      instancesWire.push(Object.freeze([component as number, kind ?? useAt!, parentRef] as const));
      return Object.freeze({
        component: declaration.declaration,
        use: useAt === null ? null : allSites[useAt]!,
        parent: parentRef,
        mount: kind ?? "use",
      });
    });
    const instanceCount = counts.instances + instances.length;
    if (instanceCount > SSR_EVIDENCE_BOUNDS_V1.instances) malformed("table.instances (bound)");

    const rowsWire: SsrEvidenceRowV1[] = [];
    const rows = list(row.rows, "table.rows", (item, position) => {
      const at = `table.rows[${position}]`;
      const [site, instance] = tuple(item, 2, at);
      const siteAt = index(site, allSites.length, `${at}[0]`);
      const instanceAt = instanceRef(instance, instanceCount, `${at}[1]`);
      rowsWire.push(Object.freeze([siteAt, instanceAt] as const));
      return Object.freeze({ occurrence: allSites[siteAt]!, instance: instanceAt });
    });
    if (counts.rows + rows.length > SSR_EVIDENCE_BOUNDS_V1.rows) malformed("table.rows (bound)");

    this.#containers.push(...containers);
    this.#sites.push(...sites);
    for (const key of keys) this.#keys.add(key);
    this.#instances.push(...instances);
    this.#rows.push(...rows);
    return Object.freeze({
      attempt: this.attempt,
      offset: Object.freeze(counts),
      containers: Object.freeze(containers),
      sites: Object.freeze(sitesWire),
      instances: Object.freeze(instancesWire),
      rows: Object.freeze(rowsWire),
    });
  }
}

function siteOf(container: unknown, siteId: unknown, at: string): AuthoredSiteRef {
  try {
    return validateAuthoredSiteRef({ container, siteId });
  } catch {
    return malformed(at);
  }
}

/** `null`, `"unavailable"`, or an instance number below `limit`. */
function instanceRef(value: unknown, limit: number, at: string): SsrEvidenceInstanceRefV1 {
  if (value === null || value === "unavailable") return value;
  return index(value, limit, at);
}

/**
 * The text of one document block: the table's JSON with every `<` escaped, so the block cannot
 * close its `<script>` or open a comment. The gateway writes the carried value as received; the
 * browser decodes it with {@link SsrEvidenceAttemptV1.acceptBlock}.
 */
export function encodeSsrEvidenceBlockV1(value: SsrEvidenceCarriedV1 | SsrEvidenceTableV1): string {
  return JSON.stringify(value).replace(/</gu, "\\u003c");
}

// ---------------------------------------------------------------------------------------------
// Hydration handoff

/**
 * Whether hydration may hand a server node to the client registration that claims it: only when
 * the client occurrence equals the server row's (same kind and site). `claim-mismatch` leaves the
 * node `unavailable` (KST_SOURCE_OCCURRENCE_UNAVAILABLE); neither record is chosen.
 */
export function ssrHydrationClaimV1(
  server: SsrEvidenceOccurrenceV1,
  client: SsrEvidenceOccurrenceV1,
): "claimed" | "claim-mismatch" {
  return server.kind === client.kind &&
    authoredSiteRefKey(server.site) === authoredSiteRefKey(client.site)
    ? "claimed"
    : "claim-mismatch";
}
