/**
 * `application_read` and `application_write`: the application projection's contract.
 * Node ids, nodes, edges, area diagnostics, the request
 * grammars and the result shapes. The derivation and the writes live in
 * `@karst/project-service`; this module only decodes requests exactly and mints and reads
 * continuation cursors, so both ends share one form.
 *
 * Results carry no basis of their own: the source-target envelope's `basis` is the basis the
 * projection was read at, and every cursor names it.
 */
import { canonicalJsonBytes, canonicalJsonText, hashCanonicalId } from "@karst/crypto";
import { type AuthoredElementHead, type AuthoredSiteAddress } from "@karst/atlas";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  CATALOG_ASSEMBLY_ID_PATTERN_V1,
  CATALOG_INSTANCE_ID_PATTERN_V1,
} from "./catalog-tool.schemas.js";
import type {
  APPLICATION_FIELD_PLACE_SKIPS_V1,
  APPLICATION_RELATED_LIST_SKIPS_V1,
  APPLICATION_UNLINKED_REASONS_V1,
} from "./application-projection-contract.schemas.js";
import {
  isAssemblyIdV1,
  isCanonicalProjectModulePath,
  isIdentAtom,
  type InstanceRecordV1,
  type JsonValue,
} from "@karst/nf-core";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import {
  APP_UPDATE_FIELDS_V1,
  ownAppUpdateV1,
  type ApplicationAppUpdateV1,
} from "./app-settings.js";
import {
  sourceControlCharacterMessageV1,
  sourceControlCharacterV1,
} from "./source-control-characters.js";
import {
  isApplicationModuleStemV1,
  parseApplicationDeclarationIdV1,
} from "./application-declaration-id.js";
import type { SourceRouteRefV1, SourceSignatureFactV1 } from "./source-facts.js";
import { LIBRARY_RECIPE_RECORDS } from "./recipes.gen.js";
import {
  applicationWriteRewriteMessageV1,
  type ApplicationWriteRewriteRowV1,
} from "./application-write-rewrite.js";
import type {
  NfCollectionFieldV1,
  NfComponentRefV1,
  NfDeclarationRefV1,
  NfNodeHandleV1,
  NfParameterPlacementV1,
} from "@karst/nf-transform/nf-operations";
import {
  CatalogFillShapeError,
  ownSourceTargetBlueprintParamsV1,
  ownSourceTargetBlueprintPlacementsV1,
  ownSourceTargetCatalogChangesV1,
  ownSourceTargetCollectionFieldV1,
  ownSourceTargetHandleBaseV1,
  joinSiteHandleV1,
  ownSourceTargetNfEditV1,
  ownSourceTargetNfNodeOperationV1,
  ownSourceTargetRemovalCollectionsV1,
  ownSourceTargetTemplateFillRequestV1,
  SOURCE_TARGET_NF_NODE_OPERATION_KINDS_V1,
  type SourceTargetBasisV1,
  type SourceTargetBlueprintFillRequestV1,
  type SourceTargetCatalogChangesV1,
  type SourceTargetCatalogInstanceAssemblyV1,
  type SourceTargetCatalogInstanceReadV1,
  type SourceTargetCatalogInstanceStatusV1,
  type SourceTargetCatalogRemovalV1,
  type SourceTargetCatalogRemoveQueryV1,
  type SourceTargetNfEditTargetV1,
  type SourceTargetNfEditV1,
  type SourceTargetNfNodeOperationV1,
  type SourceTargetTemplateFillRequestV1,
  type TemplateLiteralJsonV1,
} from "./source-target-contract.js";

export const APPLICATION_READ_TOOL_NAME_V1 = "application_read" as const;
export const APPLICATION_WRITE_TOOL_NAME_V1 = "application_write" as const;

/**
 * Node kinds in the order the overview fills and lists them: areas first, then the
 * application's data and pages, then what supports them.
 */
export const APPLICATION_NODE_KINDS_V1 = Object.freeze([
  "area",
  "collection",
  "route",
  "screen",
  "shell",
  "data-operation",
  "assembly",
  "component",
  "code",
] as const);
export type ApplicationNodeKindV1 = (typeof APPLICATION_NODE_KINDS_V1)[number];

export const APPLICATION_EDGE_KINDS_V1 = Object.freeze([
  "contains",
  "renders",
  "reads",
  "writes",
  "invokes",
  "uses",
  "relates",
  "links-to",
] as const);
export type ApplicationEdgeKindV1 = (typeof APPLICATION_EDGE_KINDS_V1)[number];

/**
 * Why a node's edges may be missing some. `unresolved-import` and `unresolved-export` cannot occur on an accepted
 * head: the save gate refuses both with KST_UNRESOLVED_IMPORT (`refuseUnresolvedProjectImportV1`).
 */
export const APPLICATION_INCOMPLETE_REASONS_V1 = Object.freeze([
  "unresolved-import",
  "unresolved-export",
  "unresolved-binding",
  "dynamic-import",
  "lexical-head",
  "dynamic-component",
  "unknown-callee",
  "drizzle",
  "computed-collection",
  "computed-href",
  "no-record-route",
  "route-gap",
] as const);
export type ApplicationIncompleteReasonV1 = (typeof APPLICATION_INCOMPLETE_REASONS_V1)[number];

/** The inference rules `areaInferred` names: rules 4–6, and a route taking the area of what it renders. */
export const APPLICATION_AREA_INFERENCE_RULES_V1 = Object.freeze([
  "co-location",
  "data-affinity",
  "use-closure",
  "renders",
] as const);
export type ApplicationAreaInferenceRuleV1 = (typeof APPLICATION_AREA_INFERENCE_RULES_V1)[number];
/**
 * Every rule that can give a node its area: its own attached tag, its module's default,
 * its assembly's area, or an inference. A write result names the rule.
 */
export const APPLICATION_MEMBERSHIP_RULES_V1 = Object.freeze([
  "tag",
  "module-default",
  "assembly",
  ...APPLICATION_AREA_INFERENCE_RULES_V1,
] as const);
export type ApplicationMembershipRuleV1 = (typeof APPLICATION_MEMBERSHIP_RULES_V1)[number];

/** KST_AREA_INCONSISTENT's closed reasons. */
export const APPLICATION_AREA_DIAGNOSTIC_REASONS_V1 = Object.freeze([
  "near-duplicate-slug",
  "unknown-parent",
  "parent-cycle",
  "conflicting-module-default",
  "conflicting-tags",
  "malformed-record",
  "invalid-slug",
  "duplicate-record",
  "member-tag",
] as const);
export type ApplicationAreaDiagnosticReasonV1 =
  (typeof APPLICATION_AREA_DIAGNOSTIC_REASONS_V1)[number];

/** An area slug: a lowercase letter, then lowercase letters, digits and hyphens. */
export function isApplicationAreaSlugV1(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]*$/u.test(value);
}

// ---------------------------------------------------------------------------------------------
// Node ids
// ---------------------------------------------------------------------------------------------

/**
 * A node id: `app`, `area:<slug>`, `collection:<name>`, `route:<fullPath>` with an optional
 * layout suffix, `decl:<module stem>#<name>`, or an assembly's own id (`a:…`).
 */
export type ApplicationNodeIdV1 =
  | "app"
  | `area:${string}`
  | `collection:${string}`
  | `route:${string}`
  | `decl:${string}#${string}`
  | `a:${string}`;

/**
 * The parts of a node id. A layout at a full path is `~layout`; sibling layouts at one full path
 * carry their file group (`~layout(<group>)`) or, for Router-table rows, which have no group, the
 * row's route address occurrence (`~layout@0.1`). `fullPath` is the route fact's full path.
 */
export type ApplicationNodeIdPartsV1 =
  | Readonly<{ form: "app" }>
  | Readonly<{ form: "area"; slug: string }>
  | Readonly<{ form: "collection"; name: string }>
  | Readonly<{ form: "route"; fullPath: string }>
  | Readonly<{ form: "layout"; fullPath: string; group?: string; occurrence?: readonly number[] }>
  | Readonly<{ form: "decl"; stem: string; name: string }>
  | Readonly<{ form: "assembly"; id: string }>;

const GROUP = /^[A-Za-z0-9][A-Za-z0-9\-_]*$/u;
const OCCURRENCE = /^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))*$/u;
/** One escaped full-path segment: `%` and `~` are spelled `%25` and `%7E`, so the first `~` ends the path. */
const ESCAPED_SEGMENT = /^(?:[^/~%]|%25|%7E)+$/u;

/** `/`, or `/`-separated non-empty segments with no trailing slash: the form route facts carry. */
function isFullPath(value: string): boolean {
  return (
    value === "/" ||
    (value.startsWith("/") &&
      value
        .slice(1)
        .split("/")
        .every((segment) => segment.length > 0))
  );
}
const escapePath = (value: string) => value.replace(/%/gu, "%25").replace(/~/gu, "%7E");
const unescapePath = (value: string) =>
  value.replace(/%25|%7E/gu, (token) => (token === "%25" ? "%" : "~"));

export {
  applicationModuleStemV1,
  isApplicationModuleStemV1,
} from "./application-declaration-id.js";

/** Spell a node id. Throws a TypeError on parts no id spells, so every formatted id parses. */
export function formatApplicationNodeIdV1(parts: ApplicationNodeIdPartsV1): ApplicationNodeIdV1 {
  switch (parts.form) {
    case "app":
      return "app";
    case "area":
      if (!isApplicationAreaSlugV1(parts.slug))
        throw new TypeError(
          `An area node id needs an area slug, not ${JSON.stringify(parts.slug)}`,
        );
      return `area:${parts.slug}`;
    case "collection":
      // A collection name is any non-empty string literal: `db` keeps the exact name as the table export,
      // "including names that are not JS identifiers" (collection-facts.ts), and blueprints take a non-empty string.
      if (parts.name.length === 0)
        throw new TypeError("A collection node id needs a collection name");
      return `collection:${parts.name}`;
    case "route":
    case "layout": {
      if (!isFullPath(parts.fullPath))
        throw new TypeError(
          `A route node id needs a full path, not ${JSON.stringify(parts.fullPath)}`,
        );
      const path = `route:${escapePath(parts.fullPath)}` as const;
      if (parts.form === "route") return path;
      if (parts.group !== undefined && parts.occurrence !== undefined)
        throw new TypeError("A layout node id carries a group or an occurrence, not both");
      if (parts.group !== undefined) {
        if (!GROUP.test(parts.group))
          throw new TypeError(
            `A layout group is a route group segment's name, not ${JSON.stringify(parts.group)}`,
          );
        return `${path}~layout(${parts.group})`;
      }
      if (parts.occurrence !== undefined) {
        if (
          parts.occurrence.length === 0 ||
          parts.occurrence.some((index) => !Number.isSafeInteger(index) || index < 0)
        ) {
          throw new TypeError("A layout occurrence is a non-empty route address occurrence");
        }
        return `${path}~layout@${parts.occurrence.join(".")}`;
      }
      return `${path}~layout`;
    }
    case "decl":
      if (!isApplicationModuleStemV1(parts.stem))
        throw new TypeError(
          `A declaration node id needs a module stem, not ${JSON.stringify(parts.stem)}`,
        );
      if (!isIdentAtom(parts.name))
        throw new TypeError(
          `A declaration node id needs a declaration name, not ${JSON.stringify(parts.name)}`,
        );
      return `decl:${parts.stem}#${parts.name}`;
    case "assembly":
      if (!isAssemblyIdV1(parts.id))
        throw new TypeError(
          `An assembly node id is the assembly's own id (a:…), not ${JSON.stringify(parts.id)}`,
        );
      return parts.id as `a:${string}`;
  }
}

/** The parts of a node id, or undefined when `value` is not one. The exact inverse of {@link formatApplicationNodeIdV1}. */
export function parseApplicationNodeIdV1(value: unknown): ApplicationNodeIdPartsV1 | undefined {
  if (typeof value !== "string") return undefined;
  if (value === "app") return Object.freeze({ form: "app" });
  if (value.startsWith("area:")) {
    const slug = value.slice("area:".length);
    return isApplicationAreaSlugV1(slug) ? Object.freeze({ form: "area", slug }) : undefined;
  }
  if (value.startsWith("collection:")) {
    const name = value.slice("collection:".length);
    return name.length === 0 ? undefined : Object.freeze({ form: "collection", name });
  }
  if (value.startsWith("route:")) {
    const rest = value.slice("route:".length);
    const tilde = rest.indexOf("~");
    const escaped = tilde < 0 ? rest : rest.slice(0, tilde);
    if (
      !(
        escaped === "/" ||
        (escaped.startsWith("/") &&
          escaped
            .slice(1)
            .split("/")
            .every((segment) => ESCAPED_SEGMENT.test(segment)))
      )
    )
      return undefined;
    const fullPath = unescapePath(escaped);
    if (tilde < 0) return Object.freeze({ form: "route", fullPath });
    const suffix = rest.slice(tilde + 1);
    if (suffix === "layout") return Object.freeze({ form: "layout", fullPath });
    if (suffix.startsWith("layout(") && suffix.endsWith(")")) {
      const group = suffix.slice("layout(".length, -1);
      return GROUP.test(group) ? Object.freeze({ form: "layout", fullPath, group }) : undefined;
    }
    if (suffix.startsWith("layout@")) {
      const occurrence = suffix.slice("layout@".length);
      return OCCURRENCE.test(occurrence) &&
        occurrence.split(".").every((index) => Number.isSafeInteger(Number(index)))
        ? Object.freeze({
            form: "layout",
            fullPath,
            occurrence: Object.freeze(occurrence.split(".").map(Number)),
          })
        : undefined;
    }
    return undefined;
  }
  if (value.startsWith("decl:")) {
    const parts = parseApplicationDeclarationIdV1(value);
    return parts === undefined ? undefined : Object.freeze({ form: "decl", ...parts });
  }
  return isAssemblyIdV1(value) ? Object.freeze({ form: "assembly", id: value }) : undefined;
}

export function isApplicationNodeIdV1(value: unknown): value is ApplicationNodeIdV1 {
  return parseApplicationNodeIdV1(value) !== undefined;
}

// ---------------------------------------------------------------------------------------------
// Nodes and edges
// ---------------------------------------------------------------------------------------------

/** A template instance a node was generated by, in summary: the instance and its catalog item. */
export interface ApplicationGeneratedBySummaryV1 {
  readonly instance: string;
  readonly item: string;
}

/** How an inference rule placed a node: the rule, and the sorted node ids that decided it. */
export interface ApplicationAreaInferenceV1 {
  readonly rule: ApplicationAreaInferenceRuleV1;
  readonly via: readonly ApplicationNodeIdV1[];
}

/**
 * One node as overviews and lists give it. The id holds the module, so there is no `module`
 * field. `assembly` is the assembly id of the instance the node was generated by.
 * `incomplete` lists, sorted and once each, why some of its edges may be missing.
 * `area` is the slug of the innermost area the node belongs to, absent when it is unassigned;
 * `areaInferred` is present when an inference rule placed it, and `areaCandidates` lists, sorted,
 * the areas the rules saw for an unassigned node when they share no ancestor chain.
 */
export interface ApplicationNodeV1 {
  readonly id: ApplicationNodeIdV1;
  readonly kind: ApplicationNodeKindV1;
  readonly name: string;
  readonly generatedBy?: ApplicationGeneratedBySummaryV1;
  readonly assembly?: string;
  readonly incomplete?: readonly ApplicationIncompleteReasonV1[];
  readonly area?: string;
  readonly areaInferred?: ApplicationAreaInferenceV1;
  readonly areaCandidates?: readonly string[];
}

/**
 * An area. `name` is the record's, or derived from the slug; `memberCount` counts
 * the members of the area and of its descendant areas. Its parent is a `contains` edge. It carries
 * none of the other node fields.
 */
export interface ApplicationAreaNodeV1 extends ApplicationNodeV1 {
  readonly id: `area:${string}`;
  readonly kind: "area";
  readonly description?: string;
  readonly memberCount: number;
}

/**
 * A declared collection field, joins included: its name beside the members its `collection()`
 * descriptor declares in canonical source, in the decoder's order. `required` and `unique` appear
 * only when true and `hasMany` only when false, as canonical source writes them; `collection.create`
 * and `collection.field.add` take the entry as it is.
 */
export type ApplicationCollectionFieldV1 = { readonly name: string } & (
  | {
      readonly type: "text" | "number" | "boolean" | "date" | "blob" | "json";
      readonly required?: true;
      readonly unique?: true;
      readonly default?: JsonValue;
      /** A date only: `"create"`, or the one field it watches and the value that stamps it. */
      readonly stampWhen?: Readonly<Record<string, string | boolean>> | "create";
      /** A number only: the digits shown after the decimal point. */
      readonly decimals?: number;
    }
  | {
      readonly type: "enum";
      readonly values: readonly string[];
      readonly colors?: Readonly<Record<string, string>>;
      /** A multiple enum, holding a set of `values`; its default is a set too. */
      readonly multiple?: true;
      readonly required?: true;
      readonly unique?: true;
      readonly default?: string | readonly string[];
    }
  | {
      readonly type: "relationship";
      readonly collection: string;
      readonly required?: true;
      readonly unique?: true;
    }
  | {
      readonly type: "join";
      readonly collection: string;
      readonly on: string;
      readonly hasMany?: false;
    }
);

/** A collection with its declared fields; its relationships are `relates` edges. */
export interface ApplicationCollectionNodeV1 extends ApplicationNodeV1 {
  readonly kind: "collection";
  readonly fields: readonly ApplicationCollectionFieldV1[];
}

/** A route; its parent (a route, or a declaration rendering the Router) and what it renders are `contains` and `renders` edges. */
export interface ApplicationRouteNodeV1 extends ApplicationNodeV1 {
  readonly kind: "route";
}

export interface ApplicationAssemblyNodeV1 extends ApplicationNodeV1 {
  readonly kind: "assembly";
  readonly blueprint: { readonly name: string; readonly version: string };
  readonly integrity: "clean";
}

export type ApplicationDeclarationNodeKindV1 = Exclude<
  ApplicationNodeKindV1,
  "area" | "collection" | "route" | "assembly" | "code"
>;
export interface ApplicationDeclarationNodeV1 extends ApplicationNodeV1 {
  readonly kind: ApplicationDeclarationNodeKindV1;
}

/** What a `code` node declares; a `const` or `let` holding an arrow or function expression is a `function`. */
export const APPLICATION_CODE_DECLARATIONS_V1 = ["function", "value", "class", "type"] as const;
export type ApplicationCodeDeclarationV1 = (typeof APPLICATION_CODE_DECLARATIONS_V1)[number];

/** A module declaration no other kind takes: a function, a value, a class, or a type alias or interface. */
export interface ApplicationCodeNodeV1 extends ApplicationNodeV1 {
  readonly kind: "code";
  readonly declaration: ApplicationCodeDeclarationV1;
}

export type ApplicationRowV1 =
  | ApplicationAreaNodeV1
  | ApplicationCollectionNodeV1
  | ApplicationRouteNodeV1
  | ApplicationAssemblyNodeV1
  | ApplicationDeclarationNodeV1
  | ApplicationCodeNodeV1;

/**
 * An edge of any kind but `relates`, which alone carries more than its ends. A `uses`, `invokes`
 * or `renders` edge from one area into another area's member that the area does not provide (not
 * exported, or tagged `@internal`) carries `note: "non-provided"`; the note is advisory.
 */
export interface ApplicationPlainEdgeV1 {
  readonly kind: Exclude<ApplicationEdgeKindV1, "relates">;
  readonly from: ApplicationNodeIdV1;
  readonly to: ApplicationNodeIdV1;
  readonly note?: "non-provided";
}

/**
 * One stored relationship, from the collection that stores it to the collection it names:
 * `name` is the relationship field, and `join` the target collection's join that reads it
 * backwards, when one exists.
 */
export interface ApplicationRelatesEdgeV1 {
  readonly kind: "relates";
  readonly from: ApplicationNodeIdV1;
  readonly to: ApplicationNodeIdV1;
  readonly name: string;
  readonly cardinality: "one" | "many";
  readonly join?: string;
}

export type ApplicationEdgeV1 = ApplicationPlainEdgeV1 | ApplicationRelatesEdgeV1;

/** An edge's end outside the page's area, as an area page lists it. */
export interface ApplicationEndpointStubV1 {
  readonly id: ApplicationNodeIdV1;
  readonly kind: ApplicationNodeKindV1;
  readonly area?: string;
}

// ---------------------------------------------------------------------------------------------
// Area diagnostics
// ---------------------------------------------------------------------------------------------

/**
 * The params of an `apply-application-operation` repair: the `application_write` operation that
 * fixes the problem, under `operation`, with the fields the projection can name.
 * A field the agent must choose, such as the slug a `member.move` repair of a conflicting module
 * default sets, is absent.
 */
export interface ApplicationOperationRepairParamsV1 {
  readonly operation: ApplicationOperationKindV1;
  readonly node?: ApplicationNodeIdV1;
  readonly module?: string;
  readonly area?: string;
  readonly slug?: string;
  readonly name?: string;
  readonly description?: string;
  readonly parent?: string | null;
  readonly path?: string;
}

export type ApplicationAreaRepairV1 =
  | Readonly<{ id: "apply-application-operation"; params: ApplicationOperationRepairParamsV1 }>
  | Readonly<{ id: "edit-area-record-by-hand"; params: Readonly<{ path: string }> }>;

/**
 * An area problem (KST_AREA_INCONSISTENT). It never refuses a save. `nodes` are the node
 * ids it names, area nodes included, and empty for a record-only problem; `paths` the module paths
 * it names.
 */
export interface ApplicationAreaDiagnosticV1 {
  readonly code: "KST_AREA_INCONSISTENT";
  readonly reason: ApplicationAreaDiagnosticReasonV1;
  readonly nodes: readonly ApplicationNodeIdV1[];
  readonly paths?: readonly string[];
  readonly repair: ApplicationAreaRepairV1;
}

/**
 * A node's generating template instance in full: its catalog item and pinned version, the
 * recorded fills, status (`integrity: "diverged"` after a hand edit), assembly membership and
 * member declarations, as `template_instance_read` names them.
 */
export interface ApplicationGeneratedByV1 extends ApplicationGeneratedBySummaryV1 {
  readonly version: string;
  readonly fills: InstanceRecordV1["fills"];
  readonly status: SourceTargetCatalogInstanceStatusV1;
  readonly assembly?: SourceTargetCatalogInstanceAssemblyV1;
  readonly members: SourceTargetCatalogInstanceReadV1["members"];
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/** An area page's scope: one area's members, or the unassigned nodes. */
export type ApplicationAreaScopeV1 = Readonly<{ area: string }> | Readonly<{ unassigned: true }>;
/** The lists a node read adds on request, and `fills`, which adds the detail's `generatedBy`. */
export const APPLICATION_NODE_LISTS_V1 = ["elements", "values", "locals", "fills"] as const;
export type ApplicationNodeListsV1 = Readonly<
  Partial<Record<(typeof APPLICATION_NODE_LISTS_V1)[number], true>>
>;
/** A node read's scope: the node and the lists it requested. */
export type ApplicationNodeScopeV1 = Readonly<{ node: ApplicationNodeIdV1 }> &
  ApplicationNodeListsV1;
/** What a continuation pages: one kind's nodes, one node's edges and requested lists, or an area page's nodes. */
export type ApplicationCursorScopeV1 =
  | Readonly<{ kind: ApplicationNodeKindV1 }>
  | ApplicationNodeScopeV1
  | ApplicationAreaScopeV1;
/** A decoded cursor: the basis id it was minted at and the offset it continues from. */
export interface ApplicationCursorV1 {
  readonly basis: `b3:${string}`;
  readonly offset: number;
}

/** A continuation as results give it and requests take it back: its scope's fields and the cursor. */
export type ApplicationContinuationV1 = ApplicationCursorScopeV1 & Readonly<{ cursor: string }>;

/**
 * An owned request. Wire forms: `{}` is the overview; `{node, elements?, values?, locals?, fills?,
 * cursor?}` is a node's detail, the cursor continuing its edges and requested lists; `{kind, cursor?}`
 * is a page of one kind's nodes; `{area, cursor?}` a page of one area's members, by slug, and
 * `{unassigned: true, cursor?}` a page of the unassigned nodes.
 * `{node, references: true, parameter?}` reads the references of a declaration's binding, or of one
 * of its parameters, and `{node, attachments: true}` the attachment anchors of its elements.
 */
export type ApplicationReadRequestV1 =
  | Readonly<{ view: "overview" }>
  | (Readonly<{ view: "detail"; cursor?: ApplicationCursorV1 }> & ApplicationNodeScopeV1)
  | Readonly<{ view: "references"; node: ApplicationNodeIdV1; parameter?: string }>
  | Readonly<{ view: "attachments"; node: ApplicationNodeIdV1 }>
  | Readonly<{ view: "list"; kind: ApplicationNodeKindV1; cursor?: ApplicationCursorV1 }>
  | Readonly<{ view: "area"; area: string; cursor?: ApplicationCursorV1 }>
  | Readonly<{ view: "unassigned"; cursor?: ApplicationCursorV1 }>;

const CURSOR_PREFIX = "ap1_";
/** As `PATCH_LIMITS_V1.cursorUtf8Bytes`. */
export const APPLICATION_CURSOR_MAX_BYTES_V1 = 2_048;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

/** The basis id cursors carry: a digest of the canonical basis. */
export function applicationCursorBasisIdV1(basis: SourceTargetBasisV1): `b3:${string}` {
  return hashCanonicalId("b3:", canonicalJsonBytes(basis));
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

/**
 * Mint the cursor that continues `scope` at `offset` on `basis`. Offset 0 is an overview's
 * continuation of a kind it showed none of.
 */
export function encodeApplicationCursorV1(
  basis: SourceTargetBasisV1,
  scope: ApplicationCursorScopeV1,
  offset: number,
): string {
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new TypeError("An application cursor continues from a non-negative offset");
  const cursor =
    CURSOR_PREFIX +
    base64url(canonicalJsonBytes({ basis: applicationCursorBasisIdV1(basis), ...scope, offset }));
  if (UTF8_ENCODER.encode(cursor).byteLength > APPLICATION_CURSOR_MAX_BYTES_V1)
    throw new TypeError("An application cursor exceeds its byte bound");
  return cursor;
}

/**
 * Read a cursor minted by {@link encodeApplicationCursorV1} for `scope`; undefined when it is
 * not one, or continues another scope. Its basis is not checked here: the derivation compares
 * it with {@link applicationCursorBasisIdV1} of the basis it reads at.
 */
export function decodeApplicationCursorV1(
  cursor: string,
  scope: ApplicationCursorScopeV1,
): ApplicationCursorV1 | undefined {
  if (!cursor.startsWith(CURSOR_PREFIX) || cursor.length > APPLICATION_CURSOR_MAX_BYTES_V1)
    return undefined;
  const body = cursor.slice(CURSOR_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/u.test(body)) return undefined;
  try {
    const binary = atob(body.replace(/-/gu, "+").replace(/_/gu, "/"));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (base64url(bytes) !== body) return undefined;
    const row = JSON.parse(UTF8_DECODER.decode(bytes)) as unknown;
    if (row === null || typeof row !== "object" || Array.isArray(row)) return undefined;
    const { basis, offset, ...rest } = row as Record<string, unknown>;
    if (
      typeof basis !== "string" ||
      !/^b3:[0-9a-f]{32}$/u.test(basis) ||
      !Number.isSafeInteger(offset) ||
      (offset as number) < 0 ||
      canonicalJsonText(rest) !== canonicalJsonText(scope) ||
      canonicalJsonText(row) !== UTF8_DECODER.decode(bytes)
    )
      return undefined;
    return Object.freeze({ basis: basis as `b3:${string}`, offset: offset as number });
  } catch {
    return undefined;
  }
}

function requestShapeError(
  component: string,
  message: string,
  field?: string,
  expected?: string,
  index?: number,
  reason: "request-shape" | "unsupported-operation" = "request-shape",
): Error {
  return Object.assign(new Error(message), {
    code: "KST_SOURCE_REQUEST_INVALID",
    fault: "user",
    repair: {
      id: "fix-source-request",
      params: {
        component,
        reason,
        ...(field === undefined ? {} : { field }),
        ...(expected === undefined ? {} : { expected }),
        ...(index === undefined ? {} : { index }),
      },
    },
  });
}

/** A KST_SOURCE_REQUEST_INVALID `request-shape` refusal of `application_read`, naming the field. */
export function applicationReadRequestShapeErrorV1(
  message: string,
  field?: string,
  expected?: string,
): Error {
  return requestShapeError(APPLICATION_READ_TOOL_NAME_V1, message, field, expected);
}

const isKind = (value: unknown): value is ApplicationNodeKindV1 =>
  APPLICATION_NODE_KINDS_V1.includes(value as ApplicationNodeKindV1);
const SLUG_EXPECTED =
  "an area slug: a lowercase letter, then lowercase letters, digits and hyphens";
const SCOPE_FIELDS = ["node", "kind", "area", "unassigned"];
const READ_FIELDS = [
  ...SCOPE_FIELDS,
  "cursor",
  "references",
  "parameter",
  "attachments",
  ...APPLICATION_NODE_LISTS_V1,
];
const READ_FIELD_NAMES =
  "node, kind, area, unassigned, cursor, references, parameter, attachments, elements, values, locals and fills";

/**
 * Own an `application_read` request (its fields without `target`). Every combination but `{}`,
 * `{node, elements?: true, values?: true, locals?: true, fills?: true, cursor?}`, `{kind, cursor?}`,
 * `{area, cursor?}`, `{unassigned: true, cursor?}` and
 * `{node, references: true, parameter?}` (a decl: or collection: node, no cursor) and
 * `{node, attachments: true}` (a decl: node, no cursor) refuses
 * KST_SOURCE_REQUEST_INVALID `request-shape`, as does a node id that does not parse, an unknown kind, an invalid
 * slug, and a cursor that is not one this scope's results gave. A template-instance id (`i:`) as `node`
 * refuses naming `template_instance_read`. Whether a node or area exists is
 * the derivation's refusal (KST_SOURCE_TARGET_NOT_FOUND).
 */
export function ownApplicationReadRequestV1(value: unknown): ApplicationReadRequestV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw applicationReadRequestShapeErrorV1(
      `application_read takes an object of ${READ_FIELD_NAMES}`,
    );
  }
  const row = value as Record<string, unknown>;
  const unknown = Object.keys(row).find((field) => !READ_FIELDS.includes(field));
  if (unknown !== undefined) {
    throw applicationReadRequestShapeErrorV1(
      `application_read takes ${READ_FIELD_NAMES}, not ${unknown}`,
      unknown,
    );
  }
  const has = (field: string) => Object.hasOwn(row, field);
  const scopes = SCOPE_FIELDS.filter((field) => has(field));
  if (scopes.length > 1) {
    throw applicationReadRequestShapeErrorV1(
      `application_read takes one of node, kind, area and unassigned, not ${scopes.join(" and ")}: node reads one node, ` +
        "kind lists one kind's nodes, area lists one area's members, unassigned lists the nodes of no area",
      scopes[1],
    );
  }
  const lists = APPLICATION_NODE_LISTS_V1.filter(has);
  if (!has("node")) {
    const field = ["references", "parameter", "attachments", ...lists].find(has);
    if (field !== undefined)
      throw applicationReadRequestShapeErrorV1(
        "references, parameter, attachments, elements, values, locals and fills belong to a node: send them with node",
        field,
        lists.includes(field as (typeof lists)[number])
          ? `{node, ${field}: true}`
          : "{node, references: true} or {node, attachments: true}",
      );
  }
  if (has("attachments") && (has("references") || has("parameter"))) {
    throw applicationReadRequestShapeErrorV1(
      "attachments reads the anchors of the node's elements, not its references: send one of them",
      "attachments",
    );
  }
  if (lists.length > 0 && (has("references") || has("parameter") || has("attachments"))) {
    throw applicationReadRequestShapeErrorV1(
      `${lists.join(", ")} add to a node's detail, not to its references or attachments: send them without references and attachments`,
      lists[0],
    );
  }
  const notTrue = lists.find((field) => row[field] !== true);
  if (notTrue !== undefined) {
    throw applicationReadRequestShapeErrorV1(
      `${notTrue} takes true: it adds the node's ${notTrue === "fills" ? "template instance with its fills and members" : notTrue}`,
      notTrue,
      "true",
    );
  }
  const cursor = (scope: ApplicationCursorScopeV1) => {
    if (!has("cursor")) return {};
    const decoded =
      typeof row.cursor === "string" ? decodeApplicationCursorV1(row.cursor, scope) : undefined;
    if (decoded === undefined) {
      throw applicationReadRequestShapeErrorV1(
        "cursor must be copied whole from the continuation of an application_read result, sent with that continuation's other fields",
        "cursor",
        "a continuation's cursor",
      );
    }
    return { cursor: decoded };
  };
  if (has("node")) {
    if (typeof row.node === "string" && CATALOG_INSTANCE_ID_PATTERN_V1.test(row.node)) {
      const read = `template_instance_read ${JSON.stringify({ id: row.node })}`;
      throw applicationReadRequestShapeErrorV1(
        `node ${row.node} is a template-instance id: read it with ${read}, or send application_read the decl: node it generated, with fills: true`,
        "node",
        read,
      );
    }
    if (!isApplicationNodeIdV1(row.node)) {
      throw applicationReadRequestShapeErrorV1(
        `node must be a node id as application_read results give it, not ${JSON.stringify(row.node)}`,
        "node",
        "an application node id",
      );
    }
    if (row.node === "app")
      throw applicationReadRequestShapeErrorV1(
        "app is the application itself: application_read with no arguments reads it",
        "node",
        "a node id other than app",
      );
    const node = row.node;
    if (has("attachments")) {
      if (row.attachments !== true)
        throw applicationReadRequestShapeErrorV1(
          "attachments takes true: it reads the attachment anchors of the node's elements",
          "attachments",
          "true",
        );
      if (has("cursor"))
        throw applicationReadRequestShapeErrorV1(
          "attachments has no cursor: it lists the anchors of every element of the node",
          "cursor",
        );
      if (parseApplicationNodeIdV1(node)?.form !== "decl") {
        throw applicationReadRequestShapeErrorV1(
          `attachments reads a declaration node (decl:<module stem>#<name>), not ${node}`,
          "node",
          "a decl: node id",
        );
      }
      return Object.freeze({ view: "attachments", node });
    }
    if (has("references") || has("parameter")) {
      if (!has("references"))
        throw applicationReadRequestShapeErrorV1(
          "parameter belongs to references: send references: true with it",
          "parameter",
          "references: true",
        );
      if (row.references !== true)
        throw applicationReadRequestShapeErrorV1(
          "references takes true: it reads the references of the node's binding",
          "references",
          "true",
        );
      if (has("cursor"))
        throw applicationReadRequestShapeErrorV1(
          "references has no cursor: it lists its sites, capped, with their counts",
          "cursor",
        );
      const form = parseApplicationNodeIdV1(node)?.form;
      if (form !== "decl" && form !== "collection") {
        throw applicationReadRequestShapeErrorV1(
          `references reads a declaration or collection node (decl:<module stem>#<name>, collection:<name>), not ${node}`,
          "node",
          "a decl: or collection: node id",
        );
      }
      if (has("parameter") && (typeof row.parameter !== "string" || row.parameter === "")) {
        throw applicationReadRequestShapeErrorV1(
          "parameter is the name of a parameter of the function or component the node declares",
          "parameter",
          "a parameter name",
        );
      }
      return Object.freeze({
        view: "references",
        node,
        ...(has("parameter") ? { parameter: row.parameter as string } : {}),
      });
    }
    const scope: ApplicationNodeScopeV1 = {
      node,
      ...Object.fromEntries(lists.map((field) => [field, true])),
    };
    return Object.freeze({ view: "detail", ...scope, ...cursor(scope) });
  }
  if (has("kind")) {
    if (!isKind(row.kind)) {
      throw applicationReadRequestShapeErrorV1(
        `kind must be one of ${APPLICATION_NODE_KINDS_V1.join(", ")}`,
        "kind",
        APPLICATION_NODE_KINDS_V1.join(" | "),
      );
    }
    const kind = row.kind;
    return Object.freeze({ view: "list", kind, ...cursor({ kind }) });
  }
  if (has("area")) {
    if (!isApplicationAreaSlugV1(row.area)) {
      throw applicationReadRequestShapeErrorV1(
        `area must be an area's slug, as in area:<slug> ids, not ${JSON.stringify(row.area)}`,
        "area",
        SLUG_EXPECTED,
      );
    }
    const area = row.area;
    return Object.freeze({ view: "area", area, ...cursor({ area }) });
  }
  if (has("unassigned")) {
    if (row.unassigned !== true)
      throw applicationReadRequestShapeErrorV1(
        "unassigned takes true: it lists the nodes of no area",
        "unassigned",
        "true",
      );
    return Object.freeze({ view: "unassigned", ...cursor({ unassigned: true }) });
  }
  if (has("cursor")) {
    throw applicationReadRequestShapeErrorV1(
      "A cursor continues a node, kind, area or unassigned page: send it with the fields of its continuation",
      "cursor",
      "{kind, cursor}, {node, cursor}, {area, cursor} or {unassigned: true, cursor}",
    );
  }
  return Object.freeze({ view: "overview" });
}

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

/** A kind the overview had to cut: how many of its nodes it left out, and where the rest are. */
export interface ApplicationTruncationV1 {
  readonly kind: ApplicationNodeKindV1;
  readonly omitted: number;
  readonly continuation: Readonly<{ kind: ApplicationNodeKindV1; cursor: string }>;
}

/**
 * `{}`: the application in one result that fits the result bound. `incomplete`
 * is the application's own (`route-gap` at the top level, `dynamic-import` in a module statement
 * that declares no node). `nodes` holds every kind in
 * {@link APPLICATION_NODE_KINDS_V1} order, then id order, without type aliases and interfaces.
 * `edges` holds every edge whose two ends are in `nodes`; `omittedEdges` counts the edges
 * between overview nodes it left out because a truncated kind cut one of their ends.
 * `areaDiagnostics` lists the area problems; the overview fills area nodes, then these, then
 * the other nodes, and `omittedAreaDiagnostics` counts the problems it cut.
 * The envelope's own `diagnostics` stay the served gate diagnostics, so these have their own name.
 */
export interface ApplicationOverviewV1 {
  readonly outcome: "overview";
  readonly incomplete?: readonly ApplicationIncompleteReasonV1[];
  readonly nodes: readonly ApplicationRowV1[];
  readonly edges: readonly ApplicationEdgeV1[];
  readonly truncated: readonly ApplicationTruncationV1[];
  readonly omittedEdges: number;
  readonly areaDiagnostics: readonly ApplicationAreaDiagnosticV1[];
  readonly omittedAreaDiagnostics: number;
}

/**
 * A JSX element a declaration node holds: its element address, which an
 * `application_write` element operation takes, its roster head, and the address of the element it is written
 * in, when it is in one. `direct` is true when the element is a direct child of `parent`, one `content`
 * step under it: in `<div><A/>{c && <B/>}</div>` `A` is direct and `B`, whose holder is an expression,
 * is not. A `jsx.move` moves only a direct child, and places only beside a direct sibling. `line` is
 * the element's 1-based start line in its module, 0 when the module has no authenticated source.
 */
export interface ApplicationElementSiteV1 {
  readonly address: AuthoredSiteAddress;
  readonly head: AuthoredElementHead;
  readonly parent?: AuthoredSiteAddress;
  readonly direct: boolean;
  readonly line: number;
}

/**
 * A value a declaration node holds: a `const` whose initializer is a
 * literal, or calls `solid-js` `createSignal` with a literal start value (`signal`), at module level
 * or in a component's body. `address` is its declaration's site address, which an `application_write`
 * `expression.replace` takes for the literal; `names` are the names it declares.
 */
export interface ApplicationValueSiteV1 {
  readonly address: AuthoredSiteAddress;
  readonly names: readonly string[];
  readonly form: "const" | "signal";
  readonly value: string | number | boolean;
}

/**
 * A declaration in a component's body: `address` is its
 * declaration's site address, which an `application_write` `rename` takes as its `target`; `names`
 * are the names it declares (`binding` picks one of several).
 */
export interface ApplicationLocalSiteV1 {
  readonly address: AuthoredSiteAddress;
  readonly names: readonly string[];
}

/**
 * `{node, cursor?}`: one node. `member` names the requested declaration when it is a
 * member of the instance whose root is `node`. `edges` hold both directions. A declaration node
 * `counts` the JSX elements and the values its declarations hold (its instance members' included)
 * and the locals its components declare in their bodies; `elements: true`, `values: true` and
 * `locals: true` list them, in source order, and `fills: true` adds `generatedBy`. Edges, then
 * the requested elements, values and locals page as one list: a page holds the next of them that
 * fit, and `continuation`, which repeats the requested fields, reads the rest. `doc` is the JSDoc without
 * `@template-instance*`, `@assembly`, `@area`, `@area-record` and `@internal` lines. `sites` are
 * the authored site addresses of the node's declarations, or a route's address.
 * `areaDiagnostics` repeats the area problems that name the node. An area's detail
 * has its `contains` edges in both directions, and `record`, the path of the record whose
 * fields it uses, when it has one. `diagnostics` is present only when this detail answers an
 * attachments read with attachment hooks off (KST_ATTACHMENT_HOOKS_OFF); it fills the envelope's `diagnostics`.
 */
export interface ApplicationNodeDetailV1 {
  readonly outcome: "read";
  readonly node: ApplicationRowV1;
  readonly member?: string;
  readonly edges: readonly ApplicationEdgeV1[];
  readonly counts?: Readonly<{ elements: number; values: number; locals: number }>;
  readonly elements?: readonly ApplicationElementSiteV1[];
  readonly values?: readonly ApplicationValueSiteV1[];
  readonly locals?: readonly ApplicationLocalSiteV1[];
  readonly continuation?: ApplicationNodeScopeV1 & Readonly<{ cursor: string }>;
  readonly signature?: SourceSignatureFactV1;
  readonly doc?: string;
  readonly fields?: readonly ApplicationCollectionFieldV1[];
  readonly generatedBy?: ApplicationGeneratedByV1;
  readonly sites: readonly (AuthoredSiteAddress | SourceRouteRefV1)[];
  readonly record?: string;
  readonly areaDiagnostics?: readonly ApplicationAreaDiagnosticV1[];
  readonly diagnostics?: readonly GateDiagnostic[];
}

/**
 * `{kind, cursor?}`: a page of one kind's nodes in id order. For `code`, type aliases and
 * interfaces follow the other nodes, each group in id order, so an overview continuation starts
 * where the overview stopped.
 */
export interface ApplicationNodePageV1 {
  readonly outcome: "listed";
  readonly kind: ApplicationNodeKindV1;
  readonly rows: readonly ApplicationRowV1[];
  readonly continuation?: Readonly<{ kind: ApplicationNodeKindV1; cursor: string }>;
}

/**
 * `{area, cursor?}` or `{unassigned: true, cursor?}`: a page of an area's members, its descendant
 * areas' members included, or of the unassigned nodes, in id order with type declarations last.
 * An edge between two of the scope's nodes is listed on the page holding its
 * source; an edge crossing the scope's boundary on the page holding its end inside the scope,
 * whose other end is listed in `external`. A page ends before a node whose edges do not fit;
 * when a page's first node alone does not fit, `omittedEdges` counts the edges cut, which its
 * `{node}` detail pages.
 */
export type ApplicationAreaPageV1 = ApplicationAreaScopeV1 &
  Readonly<{
    outcome: "listed";
    rows: readonly ApplicationRowV1[];
    edges: readonly ApplicationEdgeV1[];
    external: readonly ApplicationEndpointStubV1[];
    omittedEdges: number;
    continuation?: ApplicationAreaScopeV1 & Readonly<{ cursor: string }>;
  }>;

/** What a reference site is (the project reference analysis's kinds). */
export const APPLICATION_REFERENCE_KINDS_V1 = Object.freeze([
  "declaration",
  "import",
  "re-export",
  "jsx",
  "call",
  "write",
  "type",
  "value",
] as const);
export type ApplicationReferenceKindV1 = (typeof APPLICATION_REFERENCE_KINDS_V1)[number];

/** Why a site might use the binding but cannot be proven to; each one refuses a rename of it. */
export const APPLICATION_UNPROVEN_REASONS_V1 = Object.freeze([
  "unresolved",
  "dynamic-import",
  "computed-dynamic-import",
  "import-type-namespace",
  "merged-name",
] as const);
export type ApplicationUnprovenReasonV1 = (typeof APPLICATION_UNPROVEN_REASONS_V1)[number];

/** The most site lines a references result lists: proven, and unproven. Counts stay complete. */
export const APPLICATION_REFERENCE_LINE_CAPS_V1 = Object.freeze({ proven: 100, unproven: 50 });

/**
 * One site: its 1-based `line` (0 when the module has no authenticated source) and the line's
 * `text`, trimmed and cut, and the `owner`, the nearest enclosing function, component or `const`
 * with a name (absent at module scope). `line` and `text` name the site's start; they carry no
 * handle and no hash.
 */
export interface ApplicationReferenceSiteV1 {
  readonly line: number;
  readonly text: string;
  readonly owner?: string;
}

/** A proven use. `renamed`: spelled with the binding's name, so a rename of it changes this site. `prop`: a prop read. */
export interface ApplicationProvenReferenceV1 extends ApplicationReferenceSiteV1 {
  readonly kind: ApplicationReferenceKindV1;
  readonly renamed: boolean;
  readonly prop?: true;
}

export interface ApplicationUnprovenReferenceV1 extends ApplicationReferenceSiteV1 {
  readonly reason: ApplicationUnprovenReasonV1;
}

/** Listed sites grouped by module, in path then line order. `count` is every site; `omitted` those the cap left out. */
export interface ApplicationReferenceListV1<S> {
  readonly count: number;
  readonly omitted: number;
  readonly modules: readonly Readonly<{ path: string; sites: readonly S[] }>[];
}

/**
 * `{node, references: true, parameter?}`: the references of the binding the node declares, or of
 * its parameter, on the accepted basis. `name` is the binding. `proven` lists every site that
 * uses it, the declaration included; `unproven` those that may use it but cannot be shown to, each
 * of which refuses a rename.
 */
export interface ApplicationReferencesV1 {
  readonly outcome: "references";
  readonly node: ApplicationNodeIdV1;
  readonly name: string;
  readonly parameter?: string;
  readonly proven: ApplicationReferenceListV1<ApplicationProvenReferenceV1>;
  readonly unproven: ApplicationReferenceListV1<ApplicationUnprovenReferenceV1>;
}

/**
 * One operation an attachment anchor's compiled output supports or refuses.
 * A refusal carries the reason the compiler recorded, under KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED, or
 * KST_ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED for `compiled-shape`.
 */
export type ApplicationAttachmentOperationV1 =
  | Readonly<{
      kind: "insert-before" | "insert-after";
      supported: true;
      placement: "static-sibling" | "parent-tail";
    }>
  | Readonly<{ kind: "replace-handler"; event: string; supported: true }>
  | Readonly<{
      kind: "insert-before" | "insert-after" | "replace-handler";
      event?: string;
      supported: false;
      refusal: Readonly<{
        code:
          | "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED"
          | "KST_ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED";
        reason: string;
      }>;
    }>;

/** One binding an anchor host's scope exposes to an attachment entry's scope parameter. */
export interface ApplicationAttachmentBindingV1 {
  readonly name: string;
  /** Syntactic kind of the binder. */
  readonly kind: string;
  /** True only for `let`: an entry may assign it. */
  readonly assignable: boolean;
  /** Where the binder sits in its declaring syntax. */
  readonly position: readonly string[];
  /** False when the compiler cannot name its one declaring site; an entry cannot use it. */
  readonly targetable: boolean;
}

export interface ApplicationAttachmentAnchorV1 {
  /** The anchor an operation names: pass it to `set_program_attachment`. */
  readonly address: AuthoredSiteAddress;
  /**
   * Its host's site: the component declaration, or the control-flow element of a row callback.
   * Anchors of one program must share it. Null when nothing at the anchor is supported.
   */
  readonly host: AuthoredSiteAddress | null;
  /** The scope bindings visible at the anchor; empty when `host` is null. */
  readonly bindings: readonly ApplicationAttachmentBindingV1[];
  readonly operations: readonly ApplicationAttachmentOperationV1[];
}

/** The anchors of the elements one compiled declaration holds, each with the scope bindings it sees. */
export interface ApplicationAttachmentDeclarationV1 {
  /** The compiled declaration slot, `path#Name`. */
  readonly declaration: string;
  readonly anchors: readonly ApplicationAttachmentAnchorV1[];
}

/** Why an element has no anchor (KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING's closed reasons). */
export const APPLICATION_ATTACHMENT_UNAVAILABLE_REASONS_V1 = Object.freeze([
  "no-declaration",
  "no-support-table",
  "unknown-anchor",
] as const);
export type ApplicationAttachmentUnavailableReasonV1 =
  (typeof APPLICATION_ATTACHMENT_UNAVAILABLE_REASONS_V1)[number];

/** What the host knows of attachment anchors on one accepted base, for the elements it is asked about. */
export interface ApplicationAttachmentFactsV1 {
  readonly base: Readonly<{
    acceptedRevisionId: string;
    acceptedRecordId: string;
    rosterId: string;
  }>;
  readonly declarations: readonly ApplicationAttachmentDeclarationV1[];
  /** The elements with no anchor, counted by reason; absent when every element has one. */
  readonly unavailable?: readonly Readonly<{
    reason: ApplicationAttachmentUnavailableReasonV1;
    count: number;
  }>[];
}

/**
 * `{node, attachments: true}`: what an attachment may do at the JSX elements of a declaration node,
 * on the accepted base whose compiled support tables the host retains: its `declarations`, each
 * compiled declaration with the `anchors` of the node's elements it holds, each with its host and
 * the scope bindings visible there. An element that is not an anchor is counted in `unavailable` (KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING's reasons);
 * most of them are components and control flow, which attachments do not target. With attachment
 * hooks off the read answers the node's `{node}` detail instead, with KST_ATTACHMENT_HOOKS_OFF in `diagnostics`.
 */
export interface ApplicationAttachmentsV1 extends ApplicationAttachmentFactsV1 {
  readonly outcome: "attachments";
  readonly node: ApplicationNodeIdV1;
}

export type ApplicationReadResultV1 =
  | ApplicationOverviewV1
  | ApplicationNodeDetailV1
  | ApplicationNodePageV1
  | ApplicationAreaPageV1
  | ApplicationReferencesV1
  | ApplicationAttachmentsV1;

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

/**
 * The `application_write` entries: the step-2 projection operations, then the
 * public batch's, with one NF node operation per entry (the flat form). A host caller may also send `nf-edit` entries (`ApplicationNfEditEntryV1`).
 */
export const APPLICATION_OPERATION_KINDS_V1 = Object.freeze([
  "area.create",
  "area.update",
  "member.tag",
  "member.untag",
  "member.move",
  "area.dissolve",
  "area.delete",
  "collection.create",
  "collection.field.add",
  "instance.create",
  "instance.update",
  "instance.remove",
  "assembly.create",
  "assembly.update",
  "assembly.remove",
  ...SOURCE_TARGET_NF_NODE_OPERATION_KINDS_V1,
  "recipe.expand",
  "rename",
  "parameter.add",
  "parameter.remove",
  "component.extract",
] as const);
export type ApplicationOperationKindV1 = (typeof APPLICATION_OPERATION_KINDS_V1)[number];

/**
 * The detach entries: one template instance's or assembly's markers go and its source stays. Each
 * is its request's only entry, and only the tool's request takes one (`routable`); a batch, a recipe
 * and every other caller refuse it, so no planner meets one.
 */
export const APPLICATION_DETACH_KINDS_V1 = Object.freeze([
  "instance.detach",
  "assembly.detach",
] as const);
export type ApplicationDetachKindV1 = (typeof APPLICATION_DETACH_KINDS_V1)[number];
/**
 * `app.update` (`./app-settings.ts`): the app's name, description, tagline, footer, navigation
 * layout and theme. Alone, like a detach, only the tool's request takes one, and the coordinator
 * writes it as one source edit; beside other entries it plans in their batch, at most once.
 */
export const APPLICATION_APP_UPDATE_KIND_V1 = "app.update";
/**
 * The entries a one-entry request may run on the catalog path where a batch cannot: a dirty draft,
 * a draft-only turn, a program, a repair or a detach. A routed result's marker holds its entry's kind.
 */
export const APPLICATION_ROUTED_KINDS_V1 = Object.freeze([
  "instance.create",
  "instance.update",
  "instance.remove",
  "instance.detach",
  "assembly.create",
  "assembly.update",
  "assembly.remove",
  "assembly.detach",
] as const);
export type ApplicationRoutedKindV1 = (typeof APPLICATION_ROUTED_KINDS_V1)[number];
export function isApplicationRoutedKindV1(kind: unknown): kind is ApplicationRoutedKindV1 {
  return (APPLICATION_ROUTED_KINDS_V1 as readonly unknown[]).includes(kind);
}
/** A routed result's marker: a routed kind, or `app.update`, which the coordinator writes as one source edit. */
export type ApplicationRoutedMarkerV1 =
  | ApplicationRoutedKindV1
  | typeof APPLICATION_APP_UPDATE_KIND_V1;
export function isApplicationRoutedMarkerV1(kind: unknown): kind is ApplicationRoutedMarkerV1 {
  return kind === APPLICATION_APP_UPDATE_KIND_V1 || isApplicationRoutedKindV1(kind);
}

/**
 * The refactor entries: each edits every use of a name
 * across the project, and is its request's only entry.
 */
export const APPLICATION_REFACTOR_KINDS_V1 = Object.freeze([
  "rename",
  "parameter.add",
  "parameter.remove",
  "component.extract",
] as const);
export type ApplicationRefactorKindV1 = (typeof APPLICATION_REFACTOR_KINDS_V1)[number];
export function isApplicationRefactorKindV1(kind: unknown): kind is ApplicationRefactorKindV1 {
  return (APPLICATION_REFACTOR_KINDS_V1 as readonly unknown[]).includes(kind);
}

/**
 * What an earlier entry of the same request created: entry `ref`'s
 * object, or with `part` that assembly part's. A `collection.create` exposes its collection name,
 * an `instance.create` its instance and root, an `assembly.create` the assembly and each present
 * part's instance and root by `part`, an `area.create` its slug. A `recipe.expand` entry exposes
 * what each of its entries created by recipe `key`, which a reference to it names.
 * The request is retained with refs unresolved; the planner resolves them and refuses KST_APPLICATION_REFERENCE_UNRESOLVED.
 */
export type ApplicationRefV1 = Readonly<{ ref: number; key?: string; part?: string }>;

/**
 * KST_APPLICATION_REFERENCE_UNRESOLVED's closed reasons. The contract refuses `forward`; `fold` for an update with
 * `append`, which no create takes (a host's append alone to an assembly part joins that create); and `key` for a reference to a
 * `recipe.expand` entry without a key, or with one to another entry. Expansion refuses a `key` its
 * recipe has no entry for; the planner the others.
 */
export const APPLICATION_REF_REFUSAL_REASONS_V1 = Object.freeze([
  "forward",
  "kind",
  "part",
  "fold",
  "key",
] as const);
export type ApplicationRefRefusalReasonV1 = (typeof APPLICATION_REF_REFUSAL_REASONS_V1)[number];

/** KST_AREA_DELETE_REFUSED's closed reasons: what keeps an `area.delete` from deleting its area. */
export const APPLICATION_AREA_DELETE_REFUSAL_REASONS_V1 = Object.freeze([
  "used",
  "entry",
  "template",
  "inferred",
  "child-area",
  "split-assembly",
] as const);
export type ApplicationAreaDeleteRefusalReasonV1 =
  (typeof APPLICATION_AREA_DELETE_REFUSAL_REASONS_V1)[number];

/**
 * A KST_APPLICATION_REFERENCE_UNRESOLVED refusal of a reference: entry `index`'s field `field` (request-relative, as KST_SOURCE_REQUEST_INVALID
 * names one) holds `{ref, key?, part?}`, which `reason` refuses. Repair `fix-application-reference`.
 */
export function applicationRefRefusalV1(
  reason: ApplicationRefRefusalReasonV1,
  message: string,
  params: Readonly<{ index: number; field: string; ref: number; key?: string; part?: string }>,
): Error {
  return Object.assign(new Error(message), {
    code: "KST_APPLICATION_REFERENCE_UNRESOLVED",
    fault: "user",
    repair: {
      id: "fix-application-reference",
      params: {
        reason,
        index: params.index,
        field: params.field,
        ref: params.ref,
        ...(params.key === undefined ? {} : { key: params.key }),
        ...(params.part === undefined ? {} : { part: params.part }),
      },
    },
  });
}

/**
 * What a member operation tags: a declaration, collection or assembly node, whose
 * own tag is meant, or a module by its stem, whose default is meant. `R` stands for the object an
 * earlier entry created.
 */
export type ApplicationMemberTargetV1<R = ApplicationRefV1> =
  | Readonly<{ node: ApplicationNodeIdV1 | R }>
  | Readonly<{ module: string }>;

/** `area.dissolve`: the area goes and its code stays, retagged to the record's parent or untagged. */
export type ApplicationAreaDissolveV1 = Readonly<{ kind: "area.dissolve"; area: string }>;
/** `area.delete`: the area and its code go; its collections only with `collections: "remove"`. */
export type ApplicationAreaDeleteV1 = Readonly<{
  kind: "area.delete";
  area: string;
  collections?: SourceTargetCatalogRemoveQueryV1["collections"];
}>;
/**
 * `collection.create`: a `Collection` template fill. `fields` are the new fields in order, each
 * `{name, type, ...}`, the name beside its `collection()` descriptor's members, as
 * `collection.field.add` takes them; a relationship's or join's `collection` member may be `R`.
 * Without `path`, the generated module path.
 */
export type ApplicationCollectionCreateV1<R = ApplicationRefV1> = Readonly<{
  kind: "collection.create";
  name: string;
  fields: readonly NfCollectionFieldV1[];
  path?: string;
  area?: string | R;
}>;
/** `collection.field.add`: new fields of a collection by name, lowered by the collection's provenance. */
export type ApplicationCollectionFieldAddV1<R = ApplicationRefV1> = Readonly<{
  kind: "collection.field.add";
  collection: string | R;
  fields: readonly NfCollectionFieldV1[];
}>;
/** `instance.create`: a template fill, and the area its root is tagged into. */
export type ApplicationInstanceCreateV1<R = ApplicationRefV1> = Readonly<{
  kind: "instance.create";
  area?: string | R;
}> &
  SourceTargetTemplateFillRequestV1<R>;
/**
 * An update entry's changes. `repair` runs alone in a request of this one
 * entry, owned only with `ownApplicationWriteRequestV1`'s `routable` option, and no planner meets it.
 * `partFills` and `replan` are host inputs no model tool takes: it owns them only with its `host`
 * option.
 */
export type ApplicationUpdateChangesV1<R = ApplicationRefV1> = SourceTargetCatalogChangesV1<R>;
/** `instance.update`: a change of instance `id` (`i:…`). */
export type ApplicationInstanceUpdateV1<R = ApplicationRefV1> = Readonly<{
  kind: "instance.update";
  id: string | R;
  changes: ApplicationUpdateChangesV1<R>;
}>;
/** `instance.remove`: delete instance `id`'s generated code. */
export type ApplicationInstanceRemoveV1<R = ApplicationRefV1> = Readonly<{
  kind: "instance.remove";
  id: string | R;
  collections?: SourceTargetCatalogRemoveQueryV1["collections"];
}>;
/** `assembly.create`: a blueprint's expansion, and the area its assembly module is tagged into. */
export type ApplicationAssemblyCreateV1<R = ApplicationRefV1> = Readonly<{
  kind: "assembly.create";
  area?: string | R;
}> &
  SourceTargetBlueprintFillRequestV1<R>;
/** `assembly.update`: a change of assembly `id` (`a:…`). */
export type ApplicationAssemblyUpdateV1<R = ApplicationRefV1> = Readonly<{
  kind: "assembly.update";
  id: string | R;
  changes: ApplicationUpdateChangesV1<R>;
}>;
/** `assembly.remove`: delete assembly `id`'s generated code. */
export type ApplicationAssemblyRemoveV1<R = ApplicationRefV1> = Readonly<{
  kind: "assembly.remove";
  id: string | R;
  collections?: SourceTargetCatalogRemoveQueryV1["collections"];
}>;
/** `instance.detach`: instance `id`'s markers go and its source stays, alone in its request. */
export type ApplicationInstanceDetachV1 = Readonly<{ kind: "instance.detach"; id: string }>;
/** `assembly.detach`: assembly `id`'s record and memberships, or one `part`'s membership, go and the source stays, alone in its request. */
export type ApplicationAssemblyDetachV1 = Readonly<{
  kind: "assembly.detach";
  id: string;
  part?: string;
}>;
/**
 * One NF node operation (flat form): an element operation
 * (`jsx.property.set`, `jsx.property.remove`, `jsx.content.set`), a structural one (`jsx.remove`,
 * `jsx.move`) or a value one (`expression.replace`). Each node is named by the address
 * `application_read` drill-down lists, which the coordinator resolves at the basis, or by a host's
 * NF node handle. The coordinator groups the element operations on one element into one host
 * element edit, which the grouped operations' `scope` must agree on, and makes each other
 * operation its own host edit; `scope: "all"` changes every place the edit's target renders.
 */
export type ApplicationNfOperationV1 = SourceTargetNfNodeOperationV1<SourceTargetNfEditTargetV1> &
  Readonly<{ scope?: "all" }>;
/**
 * A host caller's `nf-edit` (the classifier): an `nf-edit` in its forms and
 * guards, each node named by its node handle. The model's tool takes no `nf-edit`: it sends
 * `ApplicationNfOperationV1` entries, which the coordinator groups into this form.
 */
export type ApplicationNfEditEntryV1 = Readonly<{ kind: "nf-edit"; nfEdit: SourceTargetNfEditV1 }>;
/**
 * `recipe.expand`: a library recipe by name and its parameter values. It
 * expands, before planning, to the entries the recipe writes, which take its place in order;
 * expansion checks the values (KST_RECIPE_PARAM_INVALID).
 */
export type ApplicationRecipeExpandV1 = Readonly<{
  kind: "recipe.expand";
  recipe: string;
  params: Readonly<Record<string, TemplateLiteralJsonV1>>;
}>;

/**
 * Where `component.extract` puts the new component: a new module, or an existing module at
 * its start or before or after one of its declarations or components.
 */
export type ApplicationExtractDestinationV1 =
  | Readonly<{ kind: "new-module"; path: string }>
  | Readonly<{
      kind: "existing-module";
      module: Readonly<{ kind: "module"; path: string }>;
      placement:
        | Readonly<{ kind: "start" }>
        | Readonly<{
            kind: "before" | "after";
            target: Extract<NfDeclarationRefV1, { scope: "module" }> | NfComponentRefV1;
          }>;
    }>;

/**
 * The refactor entries. `T` names the target: for the
 * product agent's request a string, a `decl:` or `collection:` node id or a site address
 * `application_read` lists (a declaration in a component's body under `locals`; for
 * `component.extract` an element address); for the host form (`ApplicationNfRefactorEntryV1`) the
 * NF node handle the coordinator resolved it to.
 */
export type ApplicationRefactorOperationV1<T = string> =
  | Readonly<{
      kind: "rename";
      target: T;
      name: string;
      binding?: string;
      parameter?: string;
      prop?: string;
    }>
  | Readonly<{
      kind: "parameter.add";
      target: T;
      name: string;
      type: string;
      value?: string;
      optional?: boolean;
      placement?: NfParameterPlacementV1;
    }>
  | Readonly<{ kind: "parameter.remove"; target: T; name: string }>
  | Readonly<{
      kind: "component.extract";
      target: T;
      name: string;
      destination: ApplicationExtractDestinationV1;
      types?: Readonly<Record<string, string>>;
    }>;

/**
 * A refactor entry in the host form: its NF operation with every target an NF node handle at
 * the basis, which the batch planner executes as its batch's only operation. The model's tool
 * takes no `nf-refactor`: the coordinator lowers each refactor entry to this form.
 */
export type ApplicationNfRefactorEntryV1 = Readonly<{
  kind: "nf-refactor";
  refactor: ApplicationRefactorOperationV1<Required<NfNodeHandleV1>>;
}>;

/**
 * One `application_write` entry. Areas are named by slug. `area.create` writes a record, at
 * `path` or `src/areas/<slug>.area.ts`. In `area.update` an omitted field is unchanged and
 * `null` removes it. `R` stands for a reference to an earlier entry's creation, admitted in
 * ids, member nodes, collection fills, relationship targets, a member's or create's `area`, a
 * record's `parent`, a JSX placement's `parent` and an existing-module placement's `module`.
 */
export type ApplicationOperationV1<R = ApplicationRefV1> =
  | Readonly<{
      kind: "area.create";
      slug: string;
      name?: string;
      description?: string;
      parent?: string | R;
      path?: string;
    }>
  | Readonly<{
      kind: "area.update";
      area: string;
      slug?: string;
      name?: string | null;
      description?: string | null;
      parent?: string | R | null;
    }>
  | (Readonly<{ kind: "member.tag"; area: string | R }> & ApplicationMemberTargetV1<R>)
  | (Readonly<{ kind: "member.untag" }> & ApplicationMemberTargetV1<R>)
  | (Readonly<{ kind: "member.move"; area: string | R }> & ApplicationMemberTargetV1<R>)
  | ApplicationAreaDissolveV1
  | ApplicationAreaDeleteV1
  | ApplicationCollectionCreateV1<R>
  | ApplicationCollectionFieldAddV1<R>
  | ApplicationInstanceCreateV1<R>
  | ApplicationInstanceUpdateV1<R>
  | ApplicationInstanceRemoveV1<R>
  | ApplicationAssemblyCreateV1<R>
  | ApplicationAssemblyUpdateV1<R>
  | ApplicationAssemblyRemoveV1<R>
  | ApplicationInstanceDetachV1
  | ApplicationAssemblyDetachV1
  | ApplicationNfOperationV1
  | ApplicationNfEditEntryV1
  | ApplicationRecipeExpandV1
  | ApplicationRefactorOperationV1
  | ApplicationNfRefactorEntryV1
  | ApplicationAppUpdateV1;

/** An owned `application_write` request: its entries in order, refs unresolved. The surface owns `target`, `basis` and `confirmation`. */
export interface ApplicationWriteRequestV1 {
  readonly operations: readonly ApplicationOperationV1[];
}

/**
 * `host`, a host caller (the coordinator, the classifier, a retained batch): it may send what the
 * product agent's tool refuses, `partFills` and `replan` in an `assembly.update`'s changes, owned
 * as the catalog update owns them, and `nf-edit` entries. `routable`, the tool's path alone: a request of one entry
 * may hold `changes.repair` or be a detach, which every other request refuses.
 */
export type ApplicationWriteOptionsV1 = Readonly<{
  host?: true;
  routable?: true;
}>;

/** A KST_SOURCE_REQUEST_INVALID `request-shape` refusal of `application_write`, naming the field and, for one entry's field, the entry's `index`. */
export function applicationWriteRequestShapeErrorV1(
  message: string,
  field?: string,
  expected?: string,
  index?: number,
): Error {
  return requestShapeError(APPLICATION_WRITE_TOOL_NAME_V1, message, field, expected, index);
}

/**
 * The one entry a request holds that can run on the catalog path, or undefined: exactly one entry,
 * of a routed kind, without `area`. A project also routes it only where a batch cannot run; a program
 * runs nothing else.
 */
export function applicationRoutableEntryV1(
  request: ApplicationWriteRequestV1,
): Extract<ApplicationOperationV1, { kind: ApplicationRoutedKindV1 }> | undefined {
  const [entry] = request.operations;
  if (request.operations.length !== 1 || !isApplicationRoutedKindV1(entry?.kind)) return undefined;
  return "area" in entry && entry.area !== undefined
    ? undefined
    : (entry as Extract<ApplicationOperationV1, { kind: ApplicationRoutedKindV1 }>);
}
/** What a refusal on a program says when the conversation may also write the project. */
export const PROJECT_TARGET_HINT_V1 = 'To write the project, send target: {kind: "project"}';
/** A program's `application_write` dry run always refuses; its source tools still dry-run. */
export const APPLICATION_PROGRAM_DRY_RUN_HINT_V1 =
  "On a program, assess a source change with apply_patch or source_edit dryRun.";
/**
 * The refusal of an owned request a program cannot run, naming its entry, or undefined when it can
 * run: KST_SOURCE_REQUEST_INVALID `unsupported-operation`. `projectTarget`: the conversation may write the project.
 */
export function applicationProgramRefusalV1(
  request: ApplicationWriteRequestV1,
  projectTarget: boolean,
): Error | undefined {
  if (applicationRoutableEntryV1(request) !== undefined) return undefined;
  const { operations } = request;
  const other = operations.findIndex(
    (entry) =>
      !isApplicationRoutedKindV1(entry.kind) || ("area" in entry && entry.area !== undefined),
  );
  // Every entry could run alone: the second is the one too many.
  const index = other === -1 ? 1 : other;
  const { kind } = operations[index]!;
  const why =
    other === -1
      ? "a program takes one operation per request"
      : isApplicationRoutedKindV1(kind)
        ? `${kind} takes no area on a program, which has none`
        : `${kind} is not supported on a program`;
  return requestShapeError(
    APPLICATION_WRITE_TOOL_NAME_V1,
    `operations[${index}]: ${why}; on a program application_write takes one template instance or assembly create, update, remove or detach${projectTarget ? `. ${PROJECT_TARGET_HINT_V1}` : ""}`,
    `operations[${index}]`,
    projectTarget ? 'target: {kind: "project"}' : undefined,
    index,
    "unsupported-operation",
  );
}

const OPERATION_FIELDS: Readonly<
  Record<
    | ApplicationOperationKindV1
    | ApplicationDetachKindV1
    | typeof APPLICATION_APP_UPDATE_KIND_V1
    | "nf-edit"
    | "nf-refactor",
    readonly string[]
  >
> = Object.freeze({
  "instance.detach": ["id"],
  "assembly.detach": ["id", "part"],
  "app.update": APP_UPDATE_FIELDS_V1,
  "area.create": ["slug", "name", "description", "parent", "path"],
  "area.update": ["area", "slug", "name", "description", "parent"],
  "member.tag": ["node", "module", "area"],
  "member.untag": ["node", "module"],
  "member.move": ["node", "module", "area"],
  "area.dissolve": ["area"],
  "area.delete": ["area", "collections"],
  "collection.create": ["name", "fields", "path", "area"],
  "collection.field.add": ["collection", "fields"],
  "instance.create": ["template", "fills", "placement", "name", "area"],
  "instance.update": ["id", "changes"],
  "instance.remove": ["id", "collections"],
  "assembly.create": ["blueprint", "params", "placements", "area"],
  "assembly.update": ["id", "changes"],
  "assembly.remove": ["id", "collections"],
  "jsx.property.set": ["target", "name", "valueExpression", "scope"],
  "jsx.property.remove": ["target", "name", "scope"],
  "jsx.content.set": ["target", "content", "scope"],
  "jsx.remove": ["target", "scope"],
  "jsx.move": ["target", "parent", "placement", "scope"],
  "expression.replace": ["target", "source", "scope"],
  "nf-edit": ["nfEdit"],
  "recipe.expand": ["recipe", "params"],
  rename: ["target", "name", "binding", "parameter", "prop"],
  "parameter.add": ["target", "name", "type", "value", "optional", "placement"],
  "parameter.remove": ["target", "name"],
  "component.extract": ["target", "name", "destination", "types"],
  "nf-refactor": ["refactor"],
});
/** The fields each entry kind requires; area.update's and the member operations' alternatives are checked in place. */
const REQUIRED_FIELDS: Readonly<
  Partial<
    Record<
      | ApplicationOperationKindV1
      | ApplicationDetachKindV1
      | "app.update"
      | "nf-edit"
      | "nf-refactor",
      readonly string[]
    >
  >
> = Object.freeze({
  "instance.detach": ["id"],
  "assembly.detach": ["id"],
  "area.dissolve": ["area"],
  "area.delete": ["area"],
  "collection.create": ["name", "fields"],
  "collection.field.add": ["collection", "fields"],
  "instance.create": ["template", "fills", "placement"],
  "instance.update": ["id", "changes"],
  "instance.remove": ["id"],
  "assembly.create": ["blueprint", "params"],
  "assembly.update": ["id", "changes"],
  "assembly.remove": ["id"],
  "nf-edit": ["nfEdit"],
  "recipe.expand": ["recipe", "params"],
  "jsx.property.set": ["target", "name", "valueExpression"],
  "jsx.property.remove": ["target", "name"],
  "jsx.content.set": ["target", "content"],
  "jsx.remove": ["target"],
  "jsx.move": ["target", "parent", "placement"],
  "expression.replace": ["target", "source"],
  rename: ["target", "name"],
  "parameter.add": ["target", "name", "type"],
  "parameter.remove": ["target", "name"],
  "component.extract": ["target", "name", "destination"],
  "nf-refactor": ["refactor"],
});
const MEMBER_NODE_EXPECTED = "a declaration, collection or assembly node id";
const REF_EXPECTED =
  "{ref: n}, or {ref: n, part} for an assembly part, n an earlier entry's index; {ref: n, key} for a recipe.expand entry's entry";
const ID_FORMS = {
  instance: {
    pattern: CATALOG_INSTANCE_ID_PATTERN_V1,
    expected: "a template-instance id (i:…)",
    other: "assembly",
  },
  assembly: {
    pattern: CATALOG_ASSEMBLY_ID_PATTERN_V1,
    expected: "an assembly id (a:…)",
    other: "instance",
  },
} as const;
/** A project module path outside karst-programs/, which the write path accepts. */
const isWritableModulePath = (value: unknown): value is string =>
  typeof value === "string" &&
  isCanonicalProjectModulePath(value) &&
  isPortableLogicalPath(value) &&
  !value.startsWith("karst-programs/");

const IDENT_EXPECTED = "an identifier";
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
/** `value` is a closed record with `keys` and any of `optional`. */
const closedFields = (
  value: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): value is Readonly<Record<string, unknown>> =>
  isRecord(value) &&
  Object.keys(value).every((key) => keys.includes(key) || optional.includes(key)) &&
  keys.every((key) => Object.hasOwn(value, key));

/**
 * A refactor entry's fields beside `kind` and `target`,
 * owned exactly from `row`, whose unknown and missing fields are already refused. `shape(message,
 * field, expected)` refuses KST_SOURCE_REQUEST_INVALID `request-shape` at a field path relative to the entry. Names
 * are identifiers; which names the target has, and every rule that reads the source, are the
 * executor's.
 */
function ownRefactorFields(
  row: Readonly<Record<string, unknown>>,
  kind: ApplicationRefactorKindV1,
  shape: (message: string, field: string, expected?: string) => Error,
): Omit<ApplicationRefactorOperationV1<never>, "target"> {
  const has = (field: string) => Object.hasOwn(row, field);
  const ident = (field: string, what: string): string => {
    if (typeof row[field] !== "string" || !isIdentAtom(row[field]))
      throw shape(
        `${field} must be ${what}, an identifier, not ${JSON.stringify(row[field])}`,
        field,
        IDENT_EXPECTED,
      );
    return row[field] as string;
  };
  const optional = (field: string, what: string) =>
    has(field) ? { [field]: ident(field, what) } : {};
  const name = ident(
    "name",
    kind === "component.extract"
      ? "the new component's name"
      : kind === "rename"
        ? "the new name"
        : "the parameter's name",
  );
  switch (kind) {
    case "rename":
      return Object.freeze({
        kind,
        name,
        ...optional("binding", "the declared name to rename"),
        ...optional("parameter", "the parameter to rename"),
        ...optional("prop", "the prop to rename"),
      }) as Omit<ApplicationRefactorOperationV1<never>, "target">;
    case "parameter.remove":
      return Object.freeze({ kind, name });
    case "parameter.add": {
      if (typeof row.type !== "string" || row.type.trim() === "")
        throw shape("type must be the parameter's TypeScript type text", "type", "type text");
      if (has("value") && (typeof row.value !== "string" || row.value.trim() === ""))
        throw shape(
          "value must be the TSX expression each call passes",
          "value",
          "a TSX expression",
        );
      if (has("optional") && typeof row.optional !== "boolean")
        throw shape("optional must be true or false", "optional", "a boolean");
      for (const field of ["type", "value"] as const) {
        const found =
          typeof row[field] === "string" ? sourceControlCharacterV1(row[field]) : undefined;
        if (found !== undefined)
          throw shape(sourceControlCharacterMessageV1(`parameter.add ${field}`, found), field);
      }
      let placement: NfParameterPlacementV1 | undefined;
      if (has("placement")) {
        const item = row.placement;
        const anchored = isRecord(item) && (item.kind === "before" || item.kind === "after");
        const expected = '{kind: "first" | "last"} or {kind: "before" | "after", parameter}';
        if (
          !(anchored
            ? closedFields(item, ["kind", "parameter"]) &&
              typeof item.parameter === "string" &&
              isIdentAtom(item.parameter)
            : closedFields(item, ["kind"]) && (item.kind === "first" || item.kind === "last"))
        ) {
          throw shape(
            `placement must be ${expected}, parameter naming a parameter of the function`,
            "placement",
            expected,
          );
        }
        placement = Object.freeze(
          anchored
            ? {
                kind: (item as { kind: "before" | "after" }).kind,
                parameter: (item as { parameter: string }).parameter,
              }
            : { kind: (item as { kind: "first" | "last" }).kind },
        );
      }
      return Object.freeze({
        kind,
        name,
        type: row.type,
        ...(has("value") ? { value: row.value as string } : {}),
        ...(has("optional") ? { optional: row.optional as boolean } : {}),
        ...(placement === undefined ? {} : { placement }),
      });
    }
    case "component.extract": {
      const destination = row.destination;
      const expected =
        '{kind: "new-module", path} or {kind: "existing-module", module: {kind: "module", path}, placement}';
      if (closedFields(destination, ["kind", "path"]) && destination.kind === "new-module") {
        if (!isWritableModulePath(destination.path))
          throw shape(
            "destination.path must be a project .tsx module path outside karst-programs/",
            "destination.path",
            "a project module path",
          );
        return Object.freeze({
          kind,
          name,
          destination: Object.freeze({ kind: "new-module" as const, path: destination.path }),
          ...ownTypes(),
        });
      }
      if (
        !closedFields(destination, ["kind", "module", "placement"]) ||
        destination.kind !== "existing-module"
      )
        throw shape(`destination must be ${expected}`, "destination", expected);
      const module = destination.module;
      if (
        !closedFields(module, ["kind", "path"]) ||
        module.kind !== "module" ||
        !isWritableModulePath(module.path)
      ) {
        throw shape(
          'destination.module must be {kind: "module", path}, a project module outside karst-programs/',
          "destination.module",
          '{kind: "module", path}',
        );
      }
      const placed = destination.placement;
      const placementExpected =
        '{kind: "start"}, or {kind: "before" | "after", target} with target {kind: "declaration", scope: "module", path, name} or {kind: "component", path, name}';
      let placement: Extract<
        ApplicationExtractDestinationV1,
        { kind: "existing-module" }
      >["placement"];
      if (closedFields(placed, ["kind"]) && placed.kind === "start")
        placement = Object.freeze({ kind: "start" as const });
      else {
        const target = isRecord(placed) ? placed.target : undefined;
        const declaration =
          closedFields(target, ["kind", "scope", "path", "name"]) &&
          target.kind === "declaration" &&
          target.scope === "module";
        const component =
          closedFields(target, ["kind", "path", "name"]) && target.kind === "component";
        if (
          !closedFields(placed, ["kind", "target"]) ||
          (placed.kind !== "before" && placed.kind !== "after") ||
          !(declaration || component) ||
          typeof target.path !== "string" ||
          typeof target.name !== "string" ||
          !isIdentAtom(target.name)
        ) {
          throw shape(
            `destination.placement must be ${placementExpected}`,
            "destination.placement",
            placementExpected,
          );
        }
        placement = Object.freeze({
          kind: placed.kind,
          target: Object.freeze(
            declaration
              ? {
                  kind: "declaration" as const,
                  scope: "module" as const,
                  path: target.path,
                  name: target.name,
                }
              : { kind: "component" as const, path: target.path, name: target.name },
          ),
        });
      }
      return Object.freeze({
        kind,
        name,
        destination: Object.freeze({
          kind: "existing-module" as const,
          module: Object.freeze({ kind: "module" as const, path: module.path }),
          placement,
        }),
        ...ownTypes(),
      });
    }
  }
  /** `types`: a prop's type text by prop name. */
  function ownTypes(): { readonly types?: Readonly<Record<string, string>> } {
    if (!has("types")) return {};
    const types = row.types;
    if (!isRecord(types))
      throw shape(
        "types must map a prop name to its TypeScript type text",
        "types",
        '{<prop>: "<type>"}',
      );
    for (const [prop, text] of Object.entries(types)) {
      if (!isIdentAtom(prop))
        throw shape(
          `types.${prop} must name a prop, an identifier`,
          `types.${prop}`,
          IDENT_EXPECTED,
        );
      if (typeof text !== "string" || text.trim() === "")
        throw shape(`types.${prop} must be type text`, `types.${prop}`, "type text");
    }
    return { types: Object.freeze({ ...(types as Record<string, string>) }) };
  }
}

/**
 * A refactor entry's target: for `rename` and the parameter entries a `decl:` or
 * `collection:` node id, or a site address `application_read` lists; for `component.extract` an
 * element address. Another node id form refuses, and so does a short handle without `base` or
 * without the `@` tag a read printed under it. Which nodes and addresses the basis holds is the
 * coordinator's check.
 */
function ownRefactorTarget(
  value: unknown,
  kind: ApplicationRefactorKindV1,
  shape: (message: string, field: string, expected?: string) => Error,
  base: string | undefined,
): string {
  const extract = kind === "component.extract";
  const expected = extract
    ? "an element address application_read {node, elements: true} lists"
    : "a decl: or collection: node id, or a locals address application_read {node, locals: true} lists";
  if (typeof value !== "string" || value.length === 0)
    throw shape(`target must be ${expected}`, "target", expected);
  const form = parseApplicationNodeIdV1(value)?.form;
  if (form !== undefined && (extract || (form !== "decl" && form !== "collection"))) {
    throw shape(`target must be ${expected}, not the node id ${value}`, "target", expected);
  }
  const joined = joinSiteHandleV1(value, base, "target");
  if (!joined.ok) throw shape(joined.message, "target", "a handle, or a short handle beside base");
  return joined.handle;
}

/** A host refactor entry's NF operation (`ApplicationNfRefactorEntryV1`): a refactor operation whose target is an NF node handle with its occurrence. */
function ownNfRefactor(
  value: unknown,
  shape: (message: string, field: string, expected?: string) => Error,
): ApplicationNfRefactorEntryV1["refactor"] {
  if (!isRecord(value) || !isApplicationRefactorKindV1(value.kind))
    throw shape(
      `refactor must be one of ${APPLICATION_REFACTOR_KINDS_V1.join(", ")}`,
      "refactor.kind",
    );
  const kind = value.kind;
  const fields = OPERATION_FIELDS[kind];
  const unknown = Object.keys(value).find((field) => field !== "kind" && !fields.includes(field));
  if (unknown !== undefined)
    throw shape(`${kind} takes ${fields.join(", ")}, not ${unknown}`, `refactor.${unknown}`);
  const missing = REQUIRED_FIELDS[kind]!.find((field) => !Object.hasOwn(value, field));
  if (missing !== undefined) throw shape(`${kind} needs ${missing}`, `refactor.${missing}`);
  const handle = value.target;
  if (
    !closedFields(handle, ["kind", "path", "id", "occurrence"]) ||
    handle.kind !== "node" ||
    typeof handle.path !== "string" ||
    typeof handle.id !== "string" ||
    !Array.isArray(handle.occurrence) ||
    !handle.occurrence.every((step) => Number.isSafeInteger(step) && step >= 0)
  ) {
    throw shape(
      'refactor.target must be an NF node handle {kind: "node", path, id, occurrence}',
      "refactor.target",
    );
  }
  const target = Object.freeze({
    kind: "node" as const,
    path: handle.path,
    id: handle.id,
    occurrence: Object.freeze([...(handle.occurrence as number[])]),
  });
  return Object.freeze({
    ...ownRefactorFields(value, kind, (message, field, expected) =>
      shape(message, `refactor.${field}`, expected),
    ),
    target,
  }) as ApplicationNfRefactorEntryV1["refactor"];
}

/**
 * One operation, owned exactly; `index` is its place in the request and `at` its field path
 * (`operations[2]`). `kinds` are the request's entry kinds as given, for a reference's `key`.
 */
function ownApplicationOperation(
  value: unknown,
  index: number,
  kinds: readonly unknown[],
  options: ApplicationWriteOptionsV1 | undefined,
  base: string | undefined,
): ApplicationOperationV1 {
  const at = `operations[${index}]`;
  const shapeAt = (
    message: string,
    field: string,
    expected?: string,
    reason?: "unsupported-operation",
  ) => requestShapeError(APPLICATION_WRITE_TOOL_NAME_V1, message, field, expected, index, reason);
  const shape = (message: string, field?: string, expected?: string) =>
    shapeAt(message, field === undefined ? at : `${at}.${field}`, expected);
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw shape(`${at} must be an operation object with its kind`);
  const row = value as Record<string, unknown>;
  const kind = row.kind as
    | ApplicationOperationKindV1
    | ApplicationDetachKindV1
    | typeof APPLICATION_APP_UPDATE_KIND_V1
    | "nf-edit"
    | "nf-refactor";
  // An `app.update` beside other entries plans in their batch; alone it is the tool's source edit.
  const appUpdate = kind === APPLICATION_APP_UPDATE_KIND_V1;
  const detach =
    (APPLICATION_DETACH_KINDS_V1 as readonly unknown[]).includes(kind) ||
    (appUpdate && kinds.length === 1);
  if (detach && options?.routable !== true) {
    // Alone it is refused only for a caller other than the tool, which sending it alone again cannot fix.
    throw shape(
      kinds.length === 1
        ? `${at}, an ${kind} alone, runs only from the application_write tool${appUpdate ? "; a host sends it beside other operations" : ""}`
        : `${at}, an ${kind}, must be its request's only operation. Send ${JSON.stringify({ operations: [value] })}, and the other operations in another application_write.`,
      "kind",
      "a request of this one operation",
    );
  }
  if (
    !detach &&
    !appUpdate &&
    !((kind === "nf-edit" || kind === "nf-refactor") && options?.host === true) &&
    !APPLICATION_OPERATION_KINDS_V1.includes(kind as ApplicationOperationKindV1)
  ) {
    throw shape(
      `${at}.kind must be one of ${APPLICATION_OPERATION_KINDS_V1.join(", ")}`,
      "kind",
      APPLICATION_OPERATION_KINDS_V1.join(" | "),
    );
  }
  const fields = OPERATION_FIELDS[kind];
  const unknown = Object.keys(row).find((field) => field !== "kind" && !fields.includes(field));
  if (unknown !== undefined)
    throw shape(`${kind} takes ${fields.join(", ")}, not ${unknown}`, unknown);
  const has = (field: string) => Object.hasOwn(row, field);
  const missing = REQUIRED_FIELDS[kind]?.find((field) => !has(field));
  if (missing !== undefined) throw shape(`${kind} needs ${missing}`, missing);
  /**
   * A reference at field path `field`: its exact form, an earlier entry (KST_APPLICATION_REFERENCE_UNRESOLVED `forward`), and a
   * `key` exactly when that entry is a `recipe.expand` (KST_APPLICATION_REFERENCE_UNRESOLVED `key`).
   */
  const ownRef = (item: Readonly<Record<string, unknown>>, field: string): ApplicationRefV1 => {
    const extra = Object.keys(item).find((key) => key !== "ref" && key !== "key" && key !== "part");
    if (extra !== undefined)
      throw shapeAt(
        `${field} is a reference {ref, key?, part?}, not ${extra}`,
        field,
        REF_EXPECTED,
      );
    if (!Number.isSafeInteger(item.ref) || (item.ref as number) < 0)
      throw shapeAt(
        `${field}.ref must be an entry's index, a non-negative integer`,
        field,
        REF_EXPECTED,
      );
    if (Object.hasOwn(item, "key") && (typeof item.key !== "string" || item.key.length === 0)) {
      throw shapeAt(
        `${field}.key must be a recipe key of the recipe.expand entry ${String(item.ref)}`,
        field,
        REF_EXPECTED,
      );
    }
    if (Object.hasOwn(item, "part") && (typeof item.part !== "string" || item.part.length === 0)) {
      throw shapeAt(
        `${field}.part must be a part key of the assembly entry ${String(item.ref)} creates`,
        field,
        REF_EXPECTED,
      );
    }
    const ref = item.ref as number;
    const key = Object.hasOwn(item, "key") ? (item.key as string) : undefined;
    const part = Object.hasOwn(item, "part") ? (item.part as string) : undefined;
    const named = {
      index,
      field,
      ref,
      ...(key === undefined ? {} : { key }),
      ...(part === undefined ? {} : { part }),
    };
    if (ref >= index) {
      throw applicationRefRefusalV1(
        "forward",
        `${field} names entry ${ref}; a reference names what an earlier entry created, and this is entry ${index}`,
        named,
      );
    }
    const recipe = kinds[ref] === "recipe.expand";
    if (recipe && key === undefined) {
      throw applicationRefRefusalV1(
        "key",
        `${field} names entry ${ref}, a recipe.expand; name the recipe entry whose creation it means: {ref: ${ref}, key: "<recipe key>"}`,
        named,
      );
    }
    if (!recipe && key !== undefined) {
      throw applicationRefRefusalV1(
        "key",
        `${field} gives key ${JSON.stringify(key)}, but entry ${ref} is no recipe.expand; a key names one of a recipe's entries`,
        named,
      );
    }
    return Object.freeze({
      ref,
      ...(key === undefined ? {} : { key }),
      ...(part === undefined ? {} : { part }),
    });
  };
  /** A reference `{ref, key?, part?}`; a site address `{rosterId, ref}` is not one. */
  const isRef = (item: unknown): item is Readonly<Record<string, unknown>> =>
    item !== null &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    Object.hasOwn(item, "ref") &&
    !Object.hasOwn(item, "rosterId");
  /** A source-target owner's refusal as this request's KST_SOURCE_REQUEST_INVALID, at field `field` of the entry; a coded refusal passes. */
  const owned = <T>(field: string, own: () => T): T => {
    try {
      return own();
    } catch (error) {
      if (error instanceof CatalogFillShapeError)
        throw shapeAt(error.message, error.field, error.expected);
      if (error instanceof TypeError && (error as { code?: unknown }).code === undefined)
        throw shapeAt(error.message, `${at}.${field}`);
      throw error;
    }
  };
  const slug = (field: string, nullable = false): string | null => {
    const item = row[field];
    if (nullable && item === null) return null;
    if (!isApplicationAreaSlugV1(item)) {
      throw shape(
        `${at}.${field} must be an area slug${nullable ? " or null" : ""}, not ${JSON.stringify(item)}`,
        field,
        SLUG_EXPECTED,
      );
    }
    return item;
  };
  /** A slug, or a reference to the area an earlier `area.create` named. */
  const slugOrRef = (field: string, nullable = false): string | ApplicationRefV1 | null =>
    isRef(row[field])
      ? ownRef(row[field] as Readonly<Record<string, unknown>>, `${at}.${field}`)
      : slug(field, nullable);
  const prose = (field: string, nullable = false): string | null => {
    const item = row[field];
    if (nullable && item === null) return null;
    if (typeof item !== "string" || item.trim().length === 0) {
      throw shape(
        `${at}.${field} must be non-empty text${nullable ? " or null" : ""}`,
        field,
        nullable ? "non-empty text or null" : "non-empty text",
      );
    }
    return item;
  };
  const optional = <T>(field: string, own: (field: string) => T) =>
    has(field) ? { [field]: own(field) } : {};
  const modulePath = (field: string) => {
    if (!isWritableModulePath(row[field])) {
      throw shape(
        `${at}.${field} must be a project .ts or .tsx module path outside karst-programs/, not ${JSON.stringify(row[field])}`,
        field,
        "a project module path outside karst-programs/",
      );
    }
    return row[field] as string;
  };
  const collections = () =>
    owned("collections", () =>
      ownSourceTargetRemovalCollectionsV1(row.collections, `${at}.collections`),
    );
  /** New collection fields `{name, type, ...}` in order; a descriptor's `collection` member may be a reference. */
  const collectionFields = (field: string): readonly NfCollectionFieldV1[] => {
    const item = row[field];
    if (!Array.isArray(item) || item.length === 0)
      throw shape(
        `${at}.${field} must be a non-empty list of {name, type, ...}`,
        field,
        "a non-empty array",
      );
    const names = new Set<string>();
    return Object.freeze(
      item.map((entry, position) => {
        const fieldAt = `${at}.${field}[${position}]`;
        const newField = ownSourceTargetCollectionFieldV1(entry);
        if (newField === undefined || newField.name.length === 0) {
          throw shapeAt(
            `${fieldAt} must be {name, type, ...}: a field name beside the members of its collection() descriptor, as JSON`,
            fieldAt,
          );
        }
        if (names.has(newField.name))
          throw shapeAt(
            `${fieldAt}.name repeats the field name ${JSON.stringify(newField.name)}; give each field once`,
            `${fieldAt}.name`,
          );
        names.add(newField.name);
        const target = newField.collection;
        if (target === null || typeof target !== "object") return newField;
        if (!isRef(target))
          throw shapeAt(
            `${fieldAt}.collection names a collection by name, or by a reference`,
            `${fieldAt}.collection`,
            REF_EXPECTED,
          );
        return Object.freeze({ ...newField, collection: ownRef(target, `${fieldAt}.collection`) });
      }),
    );
  };
  const catalogId = (field: string, form: keyof typeof ID_FORMS): string | ApplicationRefV1 => {
    const item = row[field];
    if (isRef(item)) return ownRef(item, `${at}.${field}`);
    if (typeof item === "string" && ID_FORMS[form].pattern.test(item)) return item;
    const other = ID_FORMS[ID_FORMS[form].other];
    throw shape(
      typeof item === "string" && other.pattern.test(item)
        ? `${kind} takes ${ID_FORMS[form].expected}; ${item} is ${other.expected}, which ` +
            `${ID_FORMS[form].other}.${kind.slice(kind.indexOf(".") + 1)} takes`
        : `${kind} needs id, ${ID_FORMS[form].expected} or a reference`,
      field,
      `${ID_FORMS[form].expected}, or ${REF_EXPECTED}`,
    );
  };
  const changes = () => {
    const item = row.changes;
    if (
      options?.routable !== true &&
      item !== null &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      Object.hasOwn(item, "repair")
    ) {
      throw shape(
        `${kind} takes no repair here: a repair restores or moves one object and is its request's only operation`,
        "changes.repair",
      );
    }
    if (
      options?.host !== true &&
      item !== null &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      Object.hasOwn(item, "partFills")
    ) {
      throw shape(
        `${kind} takes no partFills: give fills, params or placements`,
        "changes.partFills",
      );
    }
    return owned("changes", () =>
      ownSourceTargetCatalogChangesV1(item, `${at}.changes`, ownRef, {
        ...(options?.host === true ? { host: true as const } : {}),
        ...(options?.routable === true ? { repair: true as const } : {}),
        ...(base === undefined ? {} : { base }),
      }),
    ) as ApplicationUpdateChangesV1;
  };
  const area = () => optional("area", (field) => slugOrRef(field));
  switch (kind) {
    case "area.create": {
      if (!has("slug")) throw shape("area.create needs the new area's slug", "slug", SLUG_EXPECTED);
      const path = has("path") ? modulePath("path") : undefined;
      return Object.freeze({
        kind,
        slug: slug("slug") as string,
        ...optional("name", prose),
        ...optional("description", prose),
        ...optional("parent", (field) => slugOrRef(field)),
        ...(path === undefined ? {} : { path }),
      }) as ApplicationOperationV1;
    }
    case "area.update":
      if (!has("area"))
        throw shape("area.update needs the slug of the area it updates", "area", SLUG_EXPECTED);
      if (!["slug", "name", "description", "parent"].some(has))
        throw shape("area.update needs slug, name, description or parent: the fields it changes");
      return Object.freeze({
        kind,
        area: slug("area") as string,
        ...optional("slug", slug),
        ...optional("name", (field) => prose(field, true)),
        ...optional("description", (field) => prose(field, true)),
        ...optional("parent", (field) => slugOrRef(field, true)),
      }) as ApplicationOperationV1;
    case "area.dissolve":
      return Object.freeze({ kind, area: slug("area") as string });
    case "area.delete":
      return Object.freeze({
        kind,
        area: slug("area") as string,
        ...(has("collections") ? { collections: collections() } : {}),
      });
    case "collection.create": {
      if (typeof row.name !== "string" || row.name.length === 0)
        throw shape(`${at}.name must be the new collection's name`, "name", "a collection name");
      const path = has("path") ? modulePath("path") : undefined;
      return Object.freeze({
        kind,
        name: row.name,
        fields: collectionFields("fields"),
        ...(path === undefined ? {} : { path }),
        ...area(),
      }) as ApplicationOperationV1;
    }
    case "collection.field.add": {
      const collection = isRef(row.collection)
        ? ownRef(row.collection, `${at}.collection`)
        : row.collection;
      if (typeof collection === "string" ? collection.length === 0 : !isRef(collection)) {
        throw shape(
          `${at}.collection must name a collection, or be a reference to the collection an earlier entry creates`,
          "collection",
          `a collection name, or ${REF_EXPECTED}`,
        );
      }
      return Object.freeze({
        kind,
        collection: collection as string | ApplicationRefV1,
        fields: collectionFields("fields"),
      });
    }
    case "instance.create": {
      const { kind: _kind, area: _area, ...request } = row;
      const create = owned("template", () =>
        ownSourceTargetTemplateFillRequestV1(request, at, ownRef, base),
      );
      return Object.freeze({ kind, ...create, ...area() }) as ApplicationOperationV1;
    }
    case "assembly.create": {
      if (typeof row.blueprint !== "string" || row.blueprint.length === 0)
        throw shape(
          `${at}.blueprint must be a non-empty blueprint name`,
          "blueprint",
          "a blueprint name",
        );
      const params = owned("params", () =>
        ownSourceTargetBlueprintParamsV1(row.params, `${at}.params`),
      );
      const placements = has("placements")
        ? owned("placements", () =>
            ownSourceTargetBlueprintPlacementsV1(row.placements, `${at}.placements`, ownRef, base),
          )
        : undefined;
      return Object.freeze({
        kind,
        blueprint: row.blueprint,
        params,
        ...(placements === undefined ? {} : { placements }),
        ...area(),
      }) as ApplicationOperationV1;
    }
    case "instance.update":
    case "assembly.update": {
      const id = catalogId("id", kind === "instance.update" ? "instance" : "assembly");
      const owned = changes();
      // A host's append alone to an assembly part an earlier entry creates: the planner places it in that create (a CRUD create's related list).
      const partAppend =
        options?.host === true &&
        kind === "instance.update" &&
        typeof id !== "string" &&
        id.part !== undefined &&
        Object.keys(owned).length === 1;
      if (owned.append !== undefined && typeof id !== "string" && !partAppend) {
        throw applicationRefRefusalV1(
          "fold",
          `${at} appends to what entry ${id.ref} creates, and no create takes an append; give the children in that ` +
            "entry's fills, or append in a later revision against the created object's id",
          {
            index,
            field: `${at}.id`,
            ref: id.ref,
            ...(id.key === undefined ? {} : { key: id.key }),
            ...(id.part === undefined ? {} : { part: id.part }),
          },
        );
      }
      return Object.freeze({ kind, id, changes: owned }) as ApplicationOperationV1;
    }
    case "instance.remove":
    case "assembly.remove": {
      const id = catalogId("id", kind === "instance.remove" ? "instance" : "assembly");
      return Object.freeze({
        kind,
        id,
        ...(has("collections") ? { collections: collections() } : {}),
      }) as ApplicationOperationV1;
    }
    case "instance.detach":
      return Object.freeze({ kind, id: catalogId("id", "instance") }) as ApplicationOperationV1;
    case "assembly.detach": {
      if (has("part") && (typeof row.part !== "string" || row.part.length === 0))
        throw shape(`${at}.part must be a part key`, "part", "a part key");
      return Object.freeze({
        kind,
        id: catalogId("id", "assembly"),
        ...(has("part") ? { part: row.part as string } : {}),
      }) as ApplicationOperationV1;
    }
    case "app.update":
      return ownAppUpdateV1(row, shape);
    case "recipe.expand": {
      if (typeof row.recipe !== "string" || row.recipe.length === 0)
        throw shape(`${at}.recipe must be a library recipe's name`, "recipe", "a recipe name");
      const params = owned("params", () =>
        ownSourceTargetBlueprintParamsV1(row.params, `${at}.params`),
      );
      return Object.freeze({ kind, recipe: row.recipe, params });
    }
    case "jsx.property.set":
    case "jsx.property.remove":
    case "jsx.content.set":
    case "jsx.remove":
    case "jsx.move":
    case "expression.replace": {
      const { scope, ...operation } = row;
      if (scope !== undefined && scope !== "all")
        throw shape(`${at}.scope is "all" or absent`, "scope", '"all"');
      const owned = ownSourceTargetNfNodeOperationV1(operation, {
        addresses: true,
        ...(base === undefined ? {} : { base }),
      });
      if (!owned.ok)
        throw shapeAt(
          owned.message,
          owned.field === "" ? at : `${at}.${owned.field}`,
          undefined,
          owned.reason === "unsupported-operation" ? owned.reason : undefined,
        );
      return Object.freeze({
        ...owned.operation,
        ...(scope === "all" ? { scope: "all" as const } : {}),
      });
    }
    case "nf-edit": {
      const nfEdit = ownSourceTargetNfEditV1(row.nfEdit);
      if (!nfEdit.ok) {
        const { field, reason } = nfEdit.diagnostic.repair.params as {
          field: string;
          reason: string;
        };
        throw shapeAt(
          nfEdit.diagnostic.message,
          `${at}.${field}`,
          undefined,
          reason === "unsupported-operation" ? reason : undefined,
        );
      }
      return Object.freeze({ kind, nfEdit: nfEdit.edit });
    }
    case "rename":
    case "parameter.add":
    case "parameter.remove":
    case "component.extract":
      return Object.freeze({
        ...ownRefactorFields(row, kind, shape),
        target: ownRefactorTarget(row.target, kind, shape, base),
      }) as ApplicationOperationV1;
    case "nf-refactor":
      return Object.freeze({ kind, refactor: ownNfRefactor(row.refactor, shape) });
    default:
      break;
  }
  if (has("node") === has("module")) {
    throw has("node")
      ? shape(
          `${kind} takes node or module, not both: node tags one node, module sets its module's default`,
          "module",
        )
      : shape(
          `${kind} needs node or module: node tags one node, module sets its module's default`,
          "node",
          `${MEMBER_NODE_EXPECTED}, or module`,
        );
  }
  let target: ApplicationMemberTargetV1;
  if (has("node") && isRef(row.node)) target = { node: ownRef(row.node, `${at}.node`) };
  else if (has("node")) {
    const parts = parseApplicationNodeIdV1(row.node);
    if (parts === undefined)
      throw shape(
        `${at}.node must be a node id as application_read results give it, or a reference, not ${JSON.stringify(row.node)}`,
        "node",
        MEMBER_NODE_EXPECTED,
      );
    // The forms that carry no tag of their own; instance members are refused against the projection.
    if (
      parts.form === "app" ||
      parts.form === "route" ||
      parts.form === "layout" ||
      parts.form === "area"
    ) {
      throw shape(
        parts.form === "area"
          ? `${kind} tags members, not areas: an area's parent is set with area.update`
          : parts.form === "app"
            ? `${kind} tags members; app is the application itself`
            : `${kind} tags members; a route takes the area of the screen or layout it renders, so tag that`,
        "node",
        MEMBER_NODE_EXPECTED,
      );
    }
    target = { node: row.node as ApplicationNodeIdV1 };
  } else {
    if (typeof row.module !== "string" || !isApplicationModuleStemV1(row.module)) {
      throw shape(
        `${at}.module must be a module stem as decl: ids spell it (src/a/b.tsx is a/b, lib/b.ts is /lib/b), not ${JSON.stringify(row.module)}`,
        "module",
        "a module stem",
      );
    }
    target = { module: row.module };
  }
  if (kind === "member.untag") return Object.freeze({ kind, ...target });
  if (!has("area")) throw shape(`${kind} needs the slug of the area`, "area", SLUG_EXPECTED);
  return Object.freeze({
    kind,
    ...target,
    area: slugOrRef("area") as string | ApplicationRefV1,
  }) as ApplicationOperationV1;
}

/**
 * Own an `application_write` request (its fields without `target`, `basis` and `confirmation`):
 * `{operations, base?}`, a non-empty list of entries and the `rosterId:modulePath` each short handle
 * of an address field joins (`joinAuthoredSiteHandle`); the owned entries hold whole handles. A short
 * handle without `base` or without the `@` tag a read printed under it refuses, and so does a `base` of another
 * form. Anything else refuses KST_SOURCE_REQUEST_INVALID `request-shape`
 * naming the field (`operations[1].area`) and, for one entry's field, its `index`: an unknown
 * field or kind, a missing required field, a slug outside the slug grammar, a member
 * operation without exactly one of node and module, a module that is not a stem, a node id of a
 * form that takes no tag (`app`, `route:`, `area:`), a repair on an update and a detach entry unless
 * `options.routable` and the request has this one entry, part
 * fills on an update and an `nf-edit` or `nf-refactor` entry unless `options.host` (a host caller), a refactor entry beside
 * another entry, a catalog input,
 * NF node operation or `nf-edit` its own owner refuses, and a `scope` other than `"all"`. A reference names an earlier entry, or refuses
 * KST_APPLICATION_REFERENCE_UNRESOLVED `forward`; it gives a `key` exactly when that entry is a `recipe.expand`, or refuses `key`; an update with `append` of a referenced object
 * refuses `fold`, except a host's `instance.update` whose only change is an append to a referenced assembly part; what a reference names is the planner's check, and a recipe's keys expansion's. Which nodes, modules, areas and
 * objects exist, and the targets only the projection can refuse, are the write's refusals.
 */
export function ownApplicationWriteRequestV1(
  value: unknown,
  options?: ApplicationWriteOptionsV1,
): ApplicationWriteRequestV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw applicationWriteRequestShapeErrorV1("application_write takes an object of operations");
  const row = value as Record<string, unknown>;
  const unknown = Object.keys(row).find((field) => field !== "operations" && field !== "base");
  if (unknown !== undefined)
    throw applicationWriteRequestShapeErrorV1(
      `application_write takes operations and base, not ${unknown}`,
      unknown,
    );
  let base: string | undefined;
  try {
    base = ownSourceTargetHandleBaseV1(row.base);
  } catch (error) {
    throw applicationWriteRequestShapeErrorV1(
      (error as Error).message,
      "base",
      "rosterId:modulePath",
    );
  }
  if (!Array.isArray(row.operations) || row.operations.length === 0) {
    throw applicationWriteRequestShapeErrorV1(
      "operations must be a non-empty list of operations, applied in order",
      "operations",
      "a non-empty array",
    );
  }
  const kinds = row.operations.map((operation) =>
    operation !== null && typeof operation === "object"
      ? (operation as { kind?: unknown }).kind
      : undefined,
  );
  // A refactor reads and writes the batch's basis, so it is its request's only entry.
  const refactor =
    row.operations.length > 1
      ? kinds.findIndex(
          (kind) =>
            isApplicationRefactorKindV1(kind) || (kind === "nf-refactor" && options?.host === true),
        )
      : -1;
  if (refactor >= 0) {
    throw applicationWriteRequestShapeErrorV1(
      `operations[${refactor}] is a ${String(kinds[refactor])}, which edits every use of a name and is its request's only ` +
        "operation; send it alone, and the other operations in another application_write",
      `operations[${refactor}].kind`,
      "a request of this one operation",
      refactor,
    );
  }
  // A repair or a detach runs on the catalog path, which holds one entry.
  const entryOptions: ApplicationWriteOptionsV1 | undefined =
    row.operations.length === 1 ? options : options?.host === true ? { host: true } : undefined;
  return Object.freeze({
    operations: Object.freeze(
      row.operations.map((operation, index) =>
        ownApplicationOperation(operation, index, kinds, entryOptions, base),
      ),
    ),
  });
}

/**
 * An `application_write` request as sent, with each `{ref: n}` naming its own entry where a
 * collection is meant read as the one collection the earlier entries create: a field add's
 * `collection`, or a relationship field's `collection` in a `collection.create` or field add whose
 * name fits that collection's (`volunteer`, `volunteers`; a field could mean its own collection
 * otherwise) and not its own entry's. An entry creates a collection by a `collection.create` name,
 * a `CRUD` create's collection or a recipe's collection parameter (`created`). A later create is
 * another reading (O1 runs it first): a field add's collection needs none, a relationship field
 * none its name fits. Each rewrite becomes that name, with a KST_APPLICATION_WRITE_REWRITTEN
 * `self-reference` row; otherwise the reference stays and the request owner refuses it (`forward`).
 * Anything not in this shape is left as sent.
 */
export function applicationSelfReferencesNamedV1(value: unknown): {
  readonly value: unknown;
  readonly rows: readonly ApplicationWriteRewriteRowV1[];
} {
  const record = (item: unknown): item is Record<string, unknown> =>
    item !== null && typeof item === "object" && !Array.isArray(item);
  const unchanged = { value, rows: [] };
  if (!record(value) || !Array.isArray(value.operations)) return unchanged;
  const operations = value.operations as unknown[];
  const self = (item: unknown, index: number) =>
    record(item) && item.ref === index && Object.keys(item).length === 1;
  /**
   * The collections an entry creates: a `collection.create` name, a `CRUD` create's collection, and
   * each collection parameter of a recipe that is not `fromArea`, given or by its default; another
   * blueprint's collection names an existing one. Undefined when they are not known here: a
   * template instance may declare one, and an unknown recipe any.
   */
  const created = (row: unknown): readonly string[] | undefined => {
    if (!record(row)) return [];
    if (row.kind === "instance.create") return undefined;
    if (row.kind === "collection.create") return typeof row.name === "string" ? [row.name] : [];
    if (row.kind === "assembly.create")
      return row.blueprint === "CRUD" &&
        record(row.params) &&
        typeof row.params.collection === "string"
        ? [row.params.collection]
        : [];
    if (row.kind !== "recipe.expand") return [];
    const recipe = LIBRARY_RECIPE_RECORDS.find((item) => item.name === row.recipe);
    if (recipe === undefined) return undefined;
    const params = record(row.params) ? row.params : {};
    return Object.entries(recipe.params).flatMap(([name, decl]) => {
      if (decl.kind !== "collection" || decl.fromArea === true) return [];
      const value = params[name] ?? decl.default;
      return typeof value === "string" ? [value] : [];
    });
  };
  const fits = (field: unknown, collection: string) => {
    if (typeof field !== "string") return false;
    const [one, two] = [field.toLowerCase(), collection.toLowerCase()];
    return one === two || `${one}s` === two || one === `${two}s`;
  };
  const rows: ApplicationWriteRewriteRowV1[] = [];
  const rewritten = operations.map((row, index) => {
    if (!record(row) || (row.kind !== "collection.create" && row.kind !== "collection.field.add"))
      return row;
    if (
      !self(row.collection, index) &&
      !(
        Array.isArray(row.fields) &&
        row.fields.some((field: unknown) => record(field) && self(field.collection, index))
      )
    )
      return row;
    // With an entry whose creates are not known here, another reading may exist.
    if (operations.some((other, at) => at !== index && created(other) === undefined)) return row;
    const createdIn = (rows: readonly unknown[]) => rows.flatMap((other) => created(other)!);
    const names = createdIn(operations.slice(0, index));
    if (names.length !== 1) return row;
    const [collection] = names as [string];
    // A later create is another reading: the field add's collection, or a field named like it.
    const later = createdIn(operations.slice(index + 1));
    const own = row.kind === "collection.create" ? row.name : row.collection;
    const named = (field: string) => {
      rows.push({
        reason: "self-reference",
        message: applicationWriteRewriteMessageV1({
          text:
            `${field} was {ref: ${index}}, its own entry. A {ref: n} names an earlier entry (entries count from 0), ` +
            `and ${collection} is the only collection the earlier entries create, so Karst wrote "${collection}" there`,
          sent: { ref: index },
          applied: collection,
        }),
      });
      return collection;
    };
    let out = row;
    if (row.kind === "collection.field.add" && self(row.collection, index) && later.length === 0)
      out = { ...out, collection: named(`operations[${index}].collection`) };
    if (Array.isArray(row.fields))
      out = {
        ...out,
        fields: row.fields.map((field: unknown, position) =>
          record(field) &&
          self(field.collection, index) &&
          fits(field.name, collection) &&
          !fits(field.name, typeof own === "string" ? own : collection) &&
          !later.some((name) => fits(field.name, name))
            ? {
                ...field,
                collection: named(`operations[${index}].fields[${position}].collection`),
              }
            : field,
        ),
      };
    return out;
  });
  return rows.length === 0 ? unchanged : { value: { ...value, operations: rewritten }, rows };
}

/** What an `instance.create` made, as a later request names it: the instance id and its root's node id. A stub has no instance. */
export interface ApplicationCreatedInstanceV1 {
  readonly id?: string;
  readonly root: ApplicationNodeIdV1;
  /** An assembly part's: the collection it declares, under its final name. */
  readonly collection?: string;
}
/**
 * What an `assembly.create` made, by part key: a created part's instance, root and collection, with the
 * component `name` to render and the children `declared` separately placed, or a collection part
 * that borrowed an existing collection.
 */
export type ApplicationCreatedPartV1 =
  | (ApplicationCreatedInstanceV1 & {
      readonly name: string;
      readonly declared: readonly {
        readonly slot: string;
        readonly name: string;
        readonly key: string;
      }[];
    })
  | { readonly state: "borrowed"; readonly collection: string };
/** What an `assembly.create` made: the assembly id, and each part by part key. */
export interface ApplicationCreatedAssemblyV1 {
  readonly id: string;
  readonly parts: Readonly<Record<string, ApplicationCreatedPartV1>>;
}

/**
 * What a `collection.field.add` did at one place of its collection: a field-list slot of a template
 * instance at `address`, or `module`'s hand-written use. `written`: the save wrote its list with the
 * new entries; `follows`: it shows them with no list of its own; `overridden`: another entry of the
 * batch, or an assembly part's override, sets that slot; `skipped`: nothing was written, for
 * `reason`. A `written` place on an instance with hand edits has `merged`: the update kept them. A
 * `blocked` place carries the refusal its instance's update would give (`repair`); an
 * `override` place the part's `instance.update` with `override` that writes it, to send in a later
 * write (`update`), a `borrowed` place a borrowing assembly's parameter feeds the `assembly.update`
 * of that parameter, and an `asked` place the update that adds the new fields to the page's
 * `askFields`: the `assembly.update` of the parameter that feeds it on an assembly part
 * whose blueprint feeds it from one. A `badges` place is a list's badges slot that an assembly
 * parameter feeds (CRUD's `badges`) and that does not name every new boolean field: its `update`
 * is that parameter's `assembly.update`, which shows the unnamed ones as labels beside the titles.
 */
export type ApplicationFieldPlaceV1 =
  | {
      readonly instance: string;
      readonly address: string;
      readonly template: string;
      readonly outcome: "written" | "follows" | "overridden";
      /** `written` into an instance with hand edits, by an update that merged with them. */
      readonly merged?: true;
    }
  | {
      readonly instance: string;
      readonly address: string;
      readonly template: string;
      readonly outcome: "skipped";
      readonly reason: (typeof APPLICATION_FIELD_PLACE_SKIPS_V1)[number];
      readonly repair?: { readonly code: string; readonly message: string };
      readonly update?: Readonly<Record<string, unknown>>;
    }
  | { readonly module: string; readonly outcome: "skipped"; readonly reason: "hand-written" };

/**
 * A CRUD `assembly.create`'s related list for one relationship `field` targeting `collection`:
 * the RecordDetail instance its RelatedRecordList was appended to, or why none was (`skipped`).
 */
export type ApplicationRelatedListV1 =
  | { readonly field: string; readonly collection: string; readonly instance: string }
  | {
      readonly field: string;
      readonly collection: string;
      readonly skipped: (typeof APPLICATION_RELATED_LIST_SKIPS_V1)[number];
    };

/** What one entry a `recipe.expand` wrote did: an entry result without its own index, under its recipe key. */
export type ApplicationWriteExpandedResultV1 = Omit<
  ApplicationWriteEntryResultV1,
  "index" | "expanded"
>;

/**
 * One entry's result, named by `index`, its place in
 * the request. `created` names the areas an `area.create`, or a tag or create naming a new slug,
 * implied, and the component node a `component.extract` made; `renamed` the area ids a slug change
 * replaced, and the declaration node id a `rename` of a module declaration replaced.
 * The modules a refactor changed are the envelope's `modules`. A member operation, or a create with an
 * `area`, gives its target's resulting `area` and the `rule` that decided it, both absent when the
 * target is left unassigned. A create names what it made: `collection` (`collection.create`, or
 * the collection an `instance.create`'s template declares, under its final name), `instance`
 * (`instance.create`) or `assembly` (`assembly.create`); an `instance.create` also gives `name`, the
 * component it declared (the one to render), and `declared`, the children the template placed
 * separately, each with the child `key` an update of that child names. A changed create gives `covered`: its slots were covered and the batch's source was
 * verified trusted. `removal` is what an
 * `instance.remove`, `assembly.remove` or `area.delete` took and left; `dropped` an
 * `assembly.update`'s override addresses of each part it turned off; `merged` the diverged instances an
 * update merged with their hand edits (`ApplicationMergedInstanceV1`). A `recipe.expand` reports
 * each entry it wrote in `expanded` by recipe key, the area its `area.create`
 * made under the key `area`. `moved`: a changed `jsx.move`'s element at the saved revision, its
 * address there (in the destination's module), found in the saved roster; absent when no roster
 * row matches the executor's final handle. `unlinked`: the full paths of the static pages a create
 * added that no navigation links (two candidate navigations, conditional links, computed hrefs or
 * text beside the links; under file pages also no navigation and a Router render prop the host
 * cannot wrap in AppShell), and `unlinkedReason` why, by each of those paths
 * (`ApplicationUnlinkedReasonV1`).
 * `unrendered`: an `instance.create` with an `existing-module` placement declared its component
 * unexported, and no JSX tag or value reference in that module names it, so nothing renders it.
 * `refused`: the result's diagnostics belong to this entry. `related`: a CRUD
 * `assembly.create` from the request, or one a recipe writes with related lists (under its key in
 * `expanded`), lists each relationship field's related list (`ApplicationRelatedListV1`). `places`: a `collection.field.add` lists every place of its
 * collection, in place order, with what it did there (`ApplicationFieldPlaceV1`). `replanned`: a
 * host's `assembly.update` with `replan` lists each present part it names, with what the update
 * did there (`ApplicationReplannedPartV1`). `blocked`: a host's `instance.update` with
 * `conflicts: "skip"` that could not keep the instance's hand edits changed nothing; the hand-edit
 * refusal's `code` and `message`.
 */
export interface ApplicationWriteEntryResultV1 {
  readonly index: number;
  readonly outcome: "changed" | "unchanged" | "refused";
  readonly created?: readonly ApplicationNodeIdV1[];
  readonly renamed?: readonly Readonly<{ from: ApplicationNodeIdV1; to: ApplicationNodeIdV1 }>[];
  readonly area?: string;
  readonly rule?: ApplicationMembershipRuleV1;
  readonly collection?: string;
  readonly instance?: ApplicationCreatedInstanceV1;
  readonly name?: string;
  readonly declared?: readonly {
    readonly slot: string;
    readonly name: string;
    readonly key: string;
  }[];
  readonly covered?: boolean;
  readonly assembly?: ApplicationCreatedAssemblyV1;
  readonly removal?: SourceTargetCatalogRemovalV1;
  readonly dropped?: Readonly<Record<string, readonly string[]>>;
  readonly merged?: readonly ApplicationMergedInstanceV1[];
  readonly expanded?: Readonly<Record<string, ApplicationWriteExpandedResultV1>>;
  readonly moved?: { readonly address: AuthoredSiteAddress };
  readonly unlinked?: readonly string[];
  readonly unlinkedReason?: Readonly<Record<string, ApplicationUnlinkedReasonV1>>;
  readonly unrendered?: true;
  readonly related?: readonly ApplicationRelatedListV1[];
  readonly places?: readonly ApplicationFieldPlaceV1[];
  readonly replanned?: readonly ApplicationReplannedPartV1[];
  readonly blocked?: { readonly code: string; readonly message: string };
}

/**
 * A part a host's `assembly.update` names in `replan`, by part key and instance: planned again
 * (`written`), turned off by the update's parameters (`removed`), or left as it is because planning
 * it again cannot keep its hand edits (`blocked`, with that refusal as `repair`).
 */
export type ApplicationReplannedPartV1 =
  | { readonly part: string; readonly instance: string; readonly outcome: "written" | "removed" }
  | {
      readonly part: string;
      readonly instance: string;
      readonly outcome: "blocked";
      readonly repair: { readonly code: string; readonly message: string };
    };

/**
 * A diverged template instance an update merged with its hand edits: its `members` (component
 * names) and, in `kept`, each hand edit the merged code keeps, such as "TaskCollectionPageList:
 * removed attribute titleHref of `<RecordListView>`". The instance stays diverged.
 */
export interface ApplicationMergedInstanceV1 {
  readonly id: string;
  readonly members: readonly string[];
  readonly kept: readonly string[];
}

/** Why no navigation took a static page a write created (`APPLICATION_UNLINKED_REASONS_V1`). */
export type ApplicationUnlinkedReasonV1 =
  | {
      readonly kind: (typeof APPLICATION_UNLINKED_REASONS_V1)[number];
      readonly modules: readonly string[];
    }
  | { readonly kind: "none" };

/**
 * A write's domain fields, beside the mutation envelope. A saved or unchanged write lists every
 * entry in request order, with the post-write area problems that name a touched node or area.
 * A refused write lists the entries its refusal belongs to, `refused`, and none when it
 * refuses the whole request; its diagnostic also names the entry by `repair.params.index`. An
 * entry a `recipe.expand` wrote is refused under the recipe entry, in `expanded` by recipe key.
 */
export interface ApplicationWriteResultV1 {
  readonly entries: readonly ApplicationWriteEntryResultV1[];
  readonly areaDiagnostics?: readonly ApplicationAreaDiagnosticV1[];
}

/**
 * The whole projection at one basis, for host callers (the classifier): every node and edge, the
 * application's own `incomplete`, and each module's path by its stem. No tool serves it, so it has no result bound.
 */
export interface ApplicationGraphV1 {
  readonly basis: SourceTargetBasisV1;
  readonly incomplete?: readonly ApplicationIncompleteReasonV1[];
  readonly rows: readonly ApplicationRowV1[];
  readonly edges: readonly ApplicationEdgeV1[];
  readonly modules: Readonly<Record<string, string>>;
}

/**
 * The whole graph at the accepted head with every area diagnostic, for Helm's projection tab.
 * Unlike the overview, the diagnostics are not cut to a result bound.
 */
export interface ApplicationGraphReadV1 {
  readonly basis: SourceTargetBasisV1;
  readonly graph: ApplicationGraphV1;
  readonly areaDiagnostics: readonly ApplicationAreaDiagnosticV1[];
}

export {
  APPLICATION_CATALOG_DEFINITIONS_V1,
  APPLICATION_FILL_USE_V1,
  APPLICATION_TEMPLATE_USE_V1,
  APPLICATION_NODE_ID_SCHEMA_V1,
  APPLICATION_READ_REQUEST_PROPERTIES_V1,
  APPLICATION_FIELD_PLACE_SKIPS_V1,
  APPLICATION_RELATED_LIST_SKIPS_V1,
  APPLICATION_UNLINKED_REASONS_V1,
  APPLICATION_READ_RESULT_ARMS_V1,
  APPLICATION_READ_DEFINITIONS_V1,
  APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
  APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
  APPLICATION_WRITE_RESULT_DEFINITIONS_V1,
  APPLICATION_WRITE_RESULT_PROPERTIES_V1,
} from "./application-projection-contract.schemas.js";
