/**
 * Helm's projection routes (`docs/specs/helm.md#browser-routes`): the Projection tab reads the
 * application projection at the accepted head and saves area repairs and visual edits. Both the
 * service and the Helm channel parse with this module.
 *
 * - `POST /__karst/application/read` `{request}`: `request` holds `application_read`'s arguments
 *   without `target` (`{}`, `{node, cursor?}`, `{kind, cursor?}`, `{area, cursor?}`,
 *   `{unassigned: true, cursor?}`), cursors copied from earlier results. The reply is the same
 *   result `application_read` serves, at the accepted head.
 * - `POST /__karst/application/graph` `{}`: the whole graph with every area diagnostic, uncut.
 * - `POST /__karst/application/write` `{requestId, basis, operations, confirmation?}`: one
 *   `application_write` batch of {@link APPLICATION_PROJECTION_WRITE_KINDS_V1} entries against
 *   `basis` (a read's `basis`), saved as one revision. Any other kind refuses KST_SOURCE_REQUEST_INVALID naming it.
 *   A changed `jsx.move` entry names the moved element's address at the saved basis in `moved`.
 *   `requestId` names the request: sending it again with the same body returns the stored result
 *   and saves nothing. It is durable across reloads, so each gesture mints a fresh one
 *   (`crypto.randomUUID()`); the same `requestId` with another body is a system fault. While a
 *   service conversation's turn holds the writer, a new request refuses KST_HELM_EDIT_DURING_AGENT_TURN and saves nothing.
 *   A `confirmation-required` reply names what the save asks: answer reasons-only by sending the
 *   write again with `confirmation` (its `assessmentId` and `reasons`) and a fresh `requestId`;
 *   misfits and rename questions through the `confirm_operation` command by `operationId`.
 * - `POST /__karst/application/rebase` `{to, addresses}`: maps 1 to 64 site addresses, all read
 *   at one accepted revision (one `rosterId`), to the later accepted revision `to` (a read's
 *   `basis`) through each accepted revision's retained correspondence. The reply gives, per address
 *   in request order, `preserve` with its one address at `to`, or why it has none (`break`,
 *   `remove`, `missing`, `ambiguous`, `disconnected`, `unavailable`).
 *
 * - `POST /__karst/application/element` `{address}`: the facts of one element at the accepted
 *   head (`ApplicationElementFactsV1`), `address` an element address a read listed, in either
 *   spelling. An address of another roster refuses KST_SOURCE_TARGET_STALE, a fragment's KST_SOURCE_OPERATION_INAPPLICABLE `jsx-form`.
 * - `POST /__karst/application/catalog` `{query}`: one catalog read at the accepted head
 *   (`ApplicationCatalogQueryV1`): the template list with the placements each template admits, a
 *   template read under partial fills, a blueprint or recipe read, an instance or assembly by id.
 *   Element and catalog replies are served whole: the model's MCP result bound does not apply.
 * - `POST /__karst/application/check` `{basis, operation}`: whether one `jsx.move` entry, as the
 *   write takes it, would pass the executor and the host guards at `basis`, which must be the
 *   accepted head (KST_SOURCE_TARGET_STALE otherwise, as the write refuses). `ok`, or the refusal the write would
 *   give; nothing is saved, and no type check runs, so a save can still refuse. Another kind
 *   refuses KST_SOURCE_REQUEST_INVALID naming it.
 * - `POST /__karst/application/source/list` `{pathPrefix?, cursor?, limit?}`: one page of the
 *   accepted source, `source_list`'s result unchanged (`files`, and `nextCursor` while more
 *   follow), at most 200 rows.
 * - `POST /__karst/application/source/read` `{path, startLine?, lineCount?}`: `source_read`'s result
 *   for that one selection of the accepted source, at most 1,000 lines.
 *   Both answer from the accepted observation tools (`patch-source-observation.ts`), which own the
 *   fields and limits; no conversation, Pi or attachment is involved.
 * - `POST /__karst/application/source/assets` `{}`: every project asset at the accepted head
 *   (`public/` files and the images and fonts `src/` admits), each `{path, byteLength, mimeType,
 *   contentId}` in path order, in one reply (a project holds at most 4,096 assets).
 * - `POST /__karst/application/source/asset` `{path}`: that asset's bytes at the accepted head, 200
 *   with its content type, not JSON. A path that is no accepted asset refuses
 *   KST_SOURCE_PATH_CONFLICT `missing-source`, as a source read of a missing file does.
 *
 * Replies: 200 with a read, graph, element, catalog, saved, unchanged, confirmation-required,
 * rebased, ok, listed, source read or assets reply, or an asset's bytes; a refusal with 415 (not a POST with a JSON content
 * type), 400 (malformed body, KST_SOURCE_REQUEST_INVALID; a source request the tool refuses as
 * KST_PATCH_REQUEST_INVALID or KST_PATCH_REQUEST_TOO_LARGE), 413 (bound), 409 (coded: a stale basis KST_SOURCE_TARGET_STALE, an agent editing KST_HELM_EDIT_DURING_AGENT_TURN, the
 * write's or read's own refusals, the source tools' other user refusals (a missing path
 * KST_SOURCE_PATH_CONFLICT, a read over their result bound KST_SOURCE_READ_TOO_LARGE, a cursor of
 * an earlier head KST_PATCH_BASIS_STALE), and every write's refusal, which is definite whatever its fault) or 500 (any other
 * refusal made only of system faults; an `uncertain` write, whose outcome is unknown, carries
 * KST_PROGRAM_SAVE_UNSETTLED, a system fault, so it is 500; a route failure).
 * Every path answers 404 where the service serves no projection.
 */
import type { AuthoredSiteAddress } from "@karst/atlas";
import type {
  ListSourceResultV1,
  ReadSourceResultV1,
} from "@karst/authoring-surface/agent-protocol-patch";
import type {
  ApplicationAreaDiagnosticV1,
  ApplicationGraphV1,
  ApplicationOperationV1,
  ApplicationReadResultV1,
  ApplicationWriteResultV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { AuthoringConfirmationV3 } from "@karst/authoring-surface/authoring-results-v3";
import type { SourceSignatureFactV1 } from "@karst/authoring-surface/source-facts";
import type { LocalLiteralSlotV1 } from "@karst/nf-core";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogAssemblyV1,
  SourceTargetCatalogInstanceReadV1,
  SourceTargetResultV1,
  SourceTargetTemplateFillsV1,
  SourceTargetTemplateRefV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";

export const APPLICATION_PROJECTION_PATHS_V1 = Object.freeze({
  read: "/__karst/application/read",
  graph: "/__karst/application/graph",
  write: "/__karst/application/write",
  rebase: "/__karst/application/rebase",
  element: "/__karst/application/element",
  catalog: "/__karst/application/catalog",
  check: "/__karst/application/check",
  sourceList: "/__karst/application/source/list",
  sourceRead: "/__karst/application/source/read",
  sourceAssets: "/__karst/application/source/assets",
  sourceAsset: "/__karst/application/source/asset",
} as const);
export type ApplicationProjectionPathV1 =
  (typeof APPLICATION_PROJECTION_PATHS_V1)[keyof typeof APPLICATION_PROJECTION_PATHS_V1];

export function isApplicationProjectionPathV1(
  pathname: string,
): pathname is ApplicationProjectionPathV1 {
  return (Object.values(APPLICATION_PROJECTION_PATHS_V1) as readonly string[]).includes(pathname);
}

/** The largest request body of any projection route. */
export const APPLICATION_PROJECTION_REQUEST_MAX_BYTES_V1 = 64 * 1024;
/** The most addresses one selection rebase takes. */
export const APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1 = 64;
/** The longest `requestId`, in UTF-16 code units. */
export const APPLICATION_PROJECTION_REQUEST_ID_MAX_LENGTH_V1 = 128;
/**
 * The write route's operation kinds: the repairs area diagnostics name, and the visual editor's
 * element edits and moves, catalog creates and updates and recipes. Removals are not among them.
 */
export const APPLICATION_PROJECTION_WRITE_KINDS_V1 = Object.freeze([
  "member.tag",
  "member.move",
  "area.update",
  "jsx.property.set",
  "jsx.property.remove",
  "jsx.content.set",
  "jsx.move",
  "instance.create",
  "instance.update",
  "assembly.create",
  "assembly.update",
  "recipe.expand",
] as const);
export type ApplicationProjectionWriteKindV1 =
  (typeof APPLICATION_PROJECTION_WRITE_KINDS_V1)[number];
export type ApplicationProjectionWriteOperationV1 = Extract<
  ApplicationOperationV1,
  { readonly kind: ApplicationProjectionWriteKindV1 }
>;
/** The check route's one operation kind: a drag checks the move its drop would write. */
export const APPLICATION_PROJECTION_CHECK_KIND_V1 = "jsx.move";
export type ApplicationProjectionCheckOperationV1 = Extract<
  ApplicationProjectionWriteOperationV1,
  { readonly kind: typeof APPLICATION_PROJECTION_CHECK_KIND_V1 }
>;

export interface ApplicationProjectionDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}

/** A source listing page: `source_list`'s arguments without `match`; the service owns them as the tool does. */
export interface ApplicationSourceListRequestV1 {
  readonly pathPrefix?: string;
  /** A listing's `nextCursor`, sent with the same `pathPrefix` and `limit`. */
  readonly cursor?: string;
  readonly limit?: number;
}

/** One `source_read` selection; the service owns its fields as the tool does. */
export interface ApplicationSourceReadRequestV1 {
  readonly path: string;
  readonly startLine?: number;
  readonly lineCount?: number;
}

/** `source_list`'s listed result. */
export type ApplicationSourceListReplyV1 = Extract<ListSourceResultV1, { outcome: "listed" }>;
/** `source_read`'s result for the one selection. */
export type ApplicationSourceReadReplyV1 = Extract<ReadSourceResultV1, { outcome: "read" }>;

/** One project asset at the accepted head. */
export interface ApplicationSourceAssetV1 {
  readonly path: string;
  readonly byteLength: number;
  readonly mimeType: string;
  /** Changes exactly when the bytes do. */
  readonly contentId: string;
}

/** Every project asset at the accepted head, in path order. */
export interface ApplicationSourceAssetsReplyV1 {
  readonly revision: 1;
  readonly outcome: "assets";
  readonly assets: readonly ApplicationSourceAssetV1[];
}

/** One asset read: exactly `{path}`. */
export interface ApplicationSourceAssetRequestV1 {
  readonly path: string;
}

export interface ApplicationProjectionReadRequestV1 {
  /** `application_read`'s arguments without `target`; the service owns them as the tool does. */
  readonly request: Readonly<Record<string, unknown>>;
}

/**
 * A write. `operations` are the entries as `application_write` takes them; the service owns their
 * fields and refuses another kind. The operations are typed for the Helm caller; the parser checks
 * only the envelope.
 */
export interface ApplicationProjectionWriteRequestV1 {
  readonly requestId: string;
  readonly basis: SourceTargetBasisV1;
  readonly operations: readonly ApplicationProjectionWriteOperationV1[];
  /** A person's approval of the reasons a `confirmation-required` reply named; with a fresh `requestId`. */
  readonly confirmation?: AuthoringConfirmationV3;
}

/**
 * A check: `operation` is the entry a write would send, `basis` the basis it would send it at. The
 * service owns both and refuses another kind.
 */
export interface ApplicationProjectionCheckRequestV1 {
  readonly basis: SourceTargetBasisV1;
  readonly operation: ApplicationProjectionCheckOperationV1;
}

/** A check the executor and the host guards accept at `basis`, the request's. */
export interface ApplicationProjectionCheckReplyV1 {
  readonly revision: 1;
  readonly outcome: "ok";
  readonly basis: SourceTargetBasisV1;
}

/** A selection rebase: `addresses` share one `rosterId`; `to` is a project basis a read returned. */
export interface ApplicationProjectionRebaseRequestV1 {
  readonly to: SourceTargetBasisV1;
  readonly addresses: readonly AuthoredSiteAddress[];
}

/** Why the history between the addresses' revision and `to` cannot be walked; retrying does not change it. */
export type ApplicationSiteDisconnectedReasonV1 =
  | "not-ancestor"
  | "history-absent"
  | "chain-mismatch";

/**
 * One address rebased to `to`. `preserve`: exactly one site at `to`, reached through `preserve`
 * links only. `break`: exactly one site, but some link changed its identity (its head). `remove`:
 * a link removed it. `missing`: no row pairs it. `ambiguous`: more than one site, or a site and a
 * removal. `disconnected`: the history cannot be walked. `unavailable`: the history could not be
 * read now (held); a later rebase may answer.
 */
export type ApplicationSiteRebaseV1 =
  | {
      readonly address: AuthoredSiteAddress;
      readonly outcome: "preserve";
      readonly next: AuthoredSiteAddress;
    }
  | {
      readonly address: AuthoredSiteAddress;
      readonly outcome: "break" | "remove" | "missing" | "ambiguous" | "unavailable";
    }
  | {
      readonly address: AuthoredSiteAddress;
      readonly outcome: "disconnected";
      readonly reason: ApplicationSiteDisconnectedReasonV1;
    };

/** A rebase's `basis` is the request's `to`; `sites` follow the request's addresses. */
export interface ApplicationProjectionRebaseReplyV1 {
  readonly revision: 1;
  readonly outcome: "rebased";
  readonly basis: SourceTargetBasisV1;
  readonly sites: readonly ApplicationSiteRebaseV1[];
}

export interface ApplicationProjectionReadReplyV1 {
  readonly revision: 1;
  readonly outcome: "read";
  readonly basis: SourceTargetBasisV1;
  readonly result: ApplicationReadResultV1;
}

export interface ApplicationProjectionGraphReplyV1 {
  readonly revision: 1;
  readonly outcome: "graph";
  readonly basis: SourceTargetBasisV1;
  readonly graph: ApplicationGraphV1;
  /** Every area diagnostic of the basis, uncut. */
  readonly areaDiagnostics: readonly ApplicationAreaDiagnosticV1[];
}

/** A saved write's `basis` is the saved revision's; an unchanged write's the basis it was checked at. */
export interface ApplicationProjectionWriteReplyV1 {
  readonly revision: 1;
  readonly outcome: "saved" | "unchanged";
  readonly basis: SourceTargetBasisV1;
  readonly application: ApplicationWriteResultV1;
  readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
}

/** What a save asks before it lands, as `application_write` reports it. */
export type ApplicationProjectionConfirmationV1 = NonNullable<SourceTargetResultV1["confirmation"]>;

/**
 * A write that saved nothing yet: the save needs a person's confirmation. `basis` is the basis it
 * was checked at. `operationId` names it for `confirm_operation`.
 */
export interface ApplicationProjectionConfirmationReplyV1 {
  readonly revision: 1;
  readonly outcome: "confirmation-required";
  readonly basis: SourceTargetBasisV1;
  readonly confirmation: ApplicationProjectionConfirmationV1;
  readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
}

/** A served write reply. */
export type ApplicationProjectionWriteOutcomeV1 =
  | ApplicationProjectionWriteReplyV1
  | ApplicationProjectionConfirmationReplyV1;

/**
 * A refusal. A write's names the current `basis` and, when the refusal belongs to entries, their
 * results in `application`. `uncertain`: a prior save has not settled, or this one's outcome is
 * unknown; read the graph again.
 */
export interface ApplicationProjectionRefusalV1 {
  readonly revision: 1;
  readonly outcome: "refused" | "uncertain";
  readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
  readonly basis?: SourceTargetBasisV1;
  readonly application?: ApplicationWriteResultV1;
}

// ---------------------------------------------------------------------------------------------
// Element facts

/** An element's site address as a projection read lists it: its object form, or its handle spelling. */
export type ApplicationElementAddressV1 = AuthoredSiteAddress | string;

export interface ApplicationProjectionElementRequestV1 {
  readonly address: ApplicationElementAddressV1;
}

/**
 * Where an element renders. `once`: it provably renders once wherever its definition does.
 * `repeated`: a loop encloses it (`loop`), or its component or one on the way to it has several
 * uses (`uses`). `unknown`: neither is proven, for the reason given.
 */
export type ApplicationRenderScopeV1 =
  | { readonly scope: "once" }
  | { readonly scope: "repeated"; readonly reason: "loop" | "uses" }
  | {
      readonly scope: "unknown";
      readonly reason:
        | "callback"
        | "handed"
        | "not-in-component"
        | "value-use"
        | "no-use"
        | "external-use"
        | "dynamic-import"
        | "unresolved";
    };

/**
 * What the tag names: an HTML element, a `karst/catalog` export, a project component (its module
 * and name), or `unknown` (a control-flow or other package component, a member tag, or a binding
 * that does not resolve to a component).
 */
export type ApplicationElementTagV1 =
  | { readonly kind: "intrinsic"; readonly tag: string }
  | { readonly kind: "catalog"; readonly tag: string; readonly component: string }
  | {
      readonly kind: "project";
      readonly tag: string;
      readonly component: { readonly path: string; readonly name: string };
    }
  | { readonly kind: "unknown"; readonly tag: string };

/**
 * One explicit attribute, in source order. A string, number or boolean literal carries its value (a
 * bare attribute is `boolean` true); `expression` is any other value, whose source is not served.
 * `spreadAfter`: a spread attribute follows it, so the spread may supply the name and win.
 */
export type ApplicationElementAttributeV1 = {
  readonly name: string;
  readonly spreadAfter: boolean;
} & (
  | { readonly value: "string"; readonly text: string }
  | { readonly value: "number"; readonly number: number }
  | { readonly value: "boolean"; readonly boolean: boolean }
  | { readonly value: "expression" }
);

/**
 * The facts of one element at the reply's basis.
 *
 * - `address`: the element's address at that basis, in object form.
 * - `spread`: the element has a spread attribute, which may supply or override any property.
 * - `content`: `none` (no children), `text` (exactly one text child), `other` (anything else).
 * - `holder`: what holds the element: a JSX element or fragment whose content child it is, with
 *   that parent's address (a `jsx` placement beside the element names it as `parent`), or `other`
 *   (a component's returned root, a condition, a ternary branch, an attribute value, a callback's
 *   result), where nothing can be placed before or after it.
 * - `repeating`: a loop (`For`, `Repeat`, `.map`, `.flatMap`, a loop statement) below the
 *   element's module statement renders it once per item; `itemRoot` when it is the item's root.
 * - `instance`: the template instance that owns the element's module declaration.
 * - `mount`: the template instance the element, or the innermost element around it, references by
 *   its tag (the `<Name />` an `instance.create` writes). With `instance` or `mount`, node edits of
 *   the element refuse KST_EDIT_INSIDE_TEMPLATE_INSTANCE; the instance's slots change it.
 * - `writable`: the project may write the element's module.
 * - `executor`: what runs the element's module on the client.
 * - `renderScope`: where the element renders; `once` needs no `scope: "all"`.
 * - `definition`: for a `project` or `unknown` tag that names a module-level function declaration,
 *   that declaration and its signature (`parameters[0]` is a component's props).
 * - `slots`: the literals a local preview may replace, one per literal attribute value and one for
 *   the sole text child (content `text`), each with the served unit's `moduleId` and `unitId` and
 *   the literal's child-slot path from the module NF root. Offered only when the served
 *   release, at the reply's basis, issued the element's module unit and that unit's `moduleId` is
 *   the source module's NF root id (no view rewrote the module); none for an element with a spread.
 */
export interface ApplicationElementFactsV1 {
  readonly address: AuthoredSiteAddress;
  readonly tag: ApplicationElementTagV1;
  readonly attributes: readonly ApplicationElementAttributeV1[];
  readonly spread: boolean;
  readonly content:
    | { readonly kind: "none" }
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "other" };
  readonly holder:
    | { readonly kind: "element" | "fragment"; readonly parent: AuthoredSiteAddress }
    | { readonly kind: "other" };
  readonly repeating?: { readonly itemRoot: boolean };
  readonly instance?: string;
  readonly mount?: string;
  readonly writable: boolean;
  readonly executor: "esm" | "interpreter";
  readonly renderScope: ApplicationRenderScopeV1;
  readonly definition?: {
    readonly path: string;
    readonly name: string;
    readonly signature: SourceSignatureFactV1;
  };
  readonly slots: readonly LocalLiteralSlotV1[];
}

export interface ApplicationProjectionElementReplyV1 {
  readonly revision: 1;
  readonly outcome: "element";
  readonly basis: SourceTargetBasisV1;
  readonly element: ApplicationElementFactsV1;
}

// ---------------------------------------------------------------------------------------------
// Catalog reads

/**
 * One catalog read, as `template_search`, `template_read` and the instance and assembly read tools
 * take it: `list`; `read` a template under partial `fills` (default none); `read-blueprint` and
 * `read-recipe` under partial `params` (a recipe read with `params` also expands them); `instance`
 * and `assembly` by id.
 */
export type ApplicationCatalogQueryV1 =
  | { readonly kind: "list" }
  | {
      readonly kind: "read";
      readonly template: SourceTargetTemplateRefV1;
      readonly fills?: SourceTargetTemplateFillsV1;
    }
  | {
      readonly kind: "read-blueprint";
      readonly blueprint: string;
      readonly params?: Readonly<Record<string, TemplateLiteralJsonV1>>;
    }
  | {
      readonly kind: "read-recipe";
      readonly recipe: string;
      readonly params?: Readonly<Record<string, TemplateLiteralJsonV1>>;
    }
  | { readonly kind: "instance" | "assembly"; readonly id: string };

export interface ApplicationProjectionCatalogRequestV1 {
  readonly query: ApplicationCatalogQueryV1;
}

/** A template slot's kind. */
export type ApplicationTemplateSlotKindV1 =
  | "external-reference"
  | "literal"
  | "field-path"
  | "child-template"
  | "child-list"
  | "scope-binding"
  | "expression";
/** A blueprint parameter's kind; a recipe's adds `area` and `instance`. */
export type ApplicationBlueprintParamKindV1 =
  | "collection"
  | "fields"
  | "field"
  | "text"
  | "number"
  | "enum"
  | "toggle"
  | "component"
  | "labels"
  | "fieldNames"
  | "json";
/** An `instance.create` placement kind, as its placement form spells it. */
export type ApplicationTemplatePlacementKindV1 = "route" | "new-module" | "existing-module" | "jsx";
/** A collection preset: a fixed collection name, or the slot that names it, its default and its optional title slot. */
export type ApplicationCollectionPresetV1 =
  | { readonly name: string }
  | { readonly nameSlot: string; readonly default?: string; readonly titleSlot?: string };

/**
 * A listed template. `placements`: the `instance.create` placements it admits: a page template
 * only `route` (a `layout` page a route placement with only `path`), a collection preset only
 * `new-module`, a component also `route` and `jsx`, anything else `new-module` and
 * `existing-module`. A family part admits none: `partOf` names each family template and the slot
 * that takes it.
 */
export interface ApplicationCatalogTemplateV1 {
  readonly template: SourceTargetTemplateRefV1;
  readonly description: string | null;
  readonly collection?: ApplicationCollectionPresetV1;
  readonly page?: { readonly kind: "collection" | "record" | "layout" };
  /** The ids of the caller slots a create must fill, in table order; a slot the host defaults is not one. */
  readonly requiredSlots: readonly string[];
  readonly placements: readonly ApplicationTemplatePlacementKindV1[];
  readonly partOf?: readonly { readonly template: string; readonly slot: string }[];
}

export interface ApplicationCatalogBlueprintV1 {
  readonly blueprint: string;
  readonly description: string;
  readonly params: readonly {
    readonly name: string;
    readonly kind: ApplicationBlueprintParamKindV1;
    readonly default?: TemplateLiteralJsonV1;
  }[];
  readonly targets: readonly ("project" | "program")[];
}

export interface ApplicationCatalogRecipeV1 {
  readonly recipe: string;
  readonly description: string;
  readonly params: readonly {
    readonly name: string;
    readonly kind: ApplicationBlueprintParamKindV1 | "area" | "instance";
    readonly default?: TemplateLiteralJsonV1;
  }[];
}

/** One candidate value of a slot or parameter under the values given. */
export interface ApplicationTemplateCandidateV1 {
  /** A collection, field, literal, scope binding name, or exact child template reference. */
  readonly value: string | number | SourceTargetTemplateRefV1;
  /** The field's or binding's printed type. */
  readonly type?: string;
  /** A relationship field's target collection. */
  readonly target?: string;
  /** False on a scope binding whose assignability only the create checks. */
  readonly typeChecked?: false;
}

/**
 * One caller slot of a template read under partial fills, as `template_read` serves it. Child rows
 * follow their slot with ids `<slot>/<child slot>` or `<slot>[<item>]/<child slot>`. A data slot
 * takes only one of its `candidates`; `waitingFor` names the upstream slots to fill first.
 */
export interface ApplicationTemplateSlotV1 {
  readonly id: string;
  readonly kind: ApplicationTemplateSlotKindV1;
  readonly required: boolean;
  readonly optionalMember?: true;
  /** Printed TypeScript type of a fill; null while an upstream slot is unfilled or unlisted. */
  readonly type: string | null;
  /** A `literal` slot's literal kind, or the members of its literal union. */
  readonly literal?:
    | { readonly kind: "string" | "number" | "boolean" | "date" }
    | { readonly kind: "union"; readonly values: readonly (string | number)[] };
  readonly doc?: string;
  readonly from?: string;
  /** The full address of this slot's upstream row, collection or field slot. */
  readonly of?: string;
  /** The library templates a child slot takes. */
  readonly templates?: readonly string[];
  readonly whereFields?: readonly {
    readonly name: string;
    readonly kind:
      | "text"
      | "number"
      | "boolean"
      | "enum"
      | "relationship"
      | "date"
      | "blob"
      | "json";
    readonly required: boolean;
    readonly values?: readonly string[];
    readonly colors?: readonly { readonly value: string; readonly color: string }[];
    readonly multiple?: true;
  }[];
  readonly anyAccessor?: true;
  readonly rowKeys?: {
    readonly kind: "array" | "object";
    readonly members: readonly {
      readonly name: string;
      readonly type: string;
      readonly required: boolean;
      readonly values?: readonly (string | number)[];
    }[];
  };
  /** Upstream slots, by id. */
  readonly dependsOn: readonly string[];
  /** A `collection-title` slot left out: the title field the fill writes. */
  readonly default?: string;
  readonly waitingFor?: readonly string[];
  readonly candidates?: readonly ApplicationTemplateCandidateV1[];
  /** The bindings an expression fill may read, with their printed types. */
  readonly scope?: readonly { readonly name: string; readonly type: string }[];
}

/** One blueprint or recipe parameter under the values given. */
export interface ApplicationCatalogParamV1 {
  readonly name: string;
  readonly kind: ApplicationBlueprintParamKindV1 | "area" | "instance";
  /** With neither `default` nor `optional`, a create needs a value. */
  readonly default?: TemplateLiteralJsonV1;
  /** No default, and a create may leave it out. */
  readonly optional?: true;
  readonly doc?: string;
  /** A `field` parameter's collection parameter, or an `instance` parameter's. */
  readonly of?: string;
  readonly kinds?: readonly string[];
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  /** An `instance` parameter: the node kind the instance holds. */
  readonly holds?: string;
  readonly fromArea?: true;
  readonly candidates?: readonly ApplicationTemplateCandidateV1[];
  readonly waitingFor?: readonly string[];
}

/**
 * A catalog read's result. `listed`: every template (with its placements), blueprint and recipe,
 * and the templates left out (KST_TEMPLATE_BASIS_MISMATCH, KST_TEMPLATE_PREPARATION_FAILED). `read`: a template's slots under the fills
 * given; `diagnostics` names a fill that is no listed candidate (KST_TEMPLATE_FILL_COMBINATION_UNLISTED). `blueprint`: its
 * parameters and parts, each part's root template and how a create places it (`component` parts
 * take a placement in `assembly.create`'s `placements`). `recipe`: its parameters and, for a read
 * with valid `params`, the `application_write` entries it expands to and each entry's key.
 */
export type ApplicationCatalogResultV1 =
  | {
      readonly kind: "listed";
      readonly templates: readonly ApplicationCatalogTemplateV1[];
      readonly blueprints: readonly ApplicationCatalogBlueprintV1[];
      readonly recipes: readonly ApplicationCatalogRecipeV1[];
      readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
    }
  | {
      readonly kind: "read";
      readonly template: SourceTargetTemplateRefV1;
      readonly description: string | null;
      readonly collection?: ApplicationCollectionPresetV1;
      readonly page?: { readonly kind: "collection" | "record" | "layout" };
      readonly slots: readonly ApplicationTemplateSlotV1[];
      readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
    }
  | {
      readonly kind: "blueprint";
      readonly blueprint: string;
      readonly description: string;
      readonly params: readonly ApplicationCatalogParamV1[];
      readonly parts: readonly {
        readonly part: string;
        readonly template: string;
        readonly placement: "route" | "module" | "component";
        readonly when?: string;
        readonly path?: string;
      }[];
      readonly targets: readonly ("project" | "program")[];
      readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
    }
  | {
      readonly kind: "recipe";
      readonly recipe: string;
      readonly description: string;
      readonly area: { readonly create: string } | { readonly of: string };
      readonly params: readonly ApplicationCatalogParamV1[];
      readonly entries?: readonly ApplicationOperationV1[];
      readonly keys?: Readonly<Record<string, string>>;
      readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
    }
  | { readonly kind: "instance"; readonly instance: SourceTargetCatalogInstanceReadV1 }
  | { readonly kind: "assembly"; readonly assembly: SourceTargetCatalogAssemblyV1 };

export interface ApplicationProjectionCatalogReplyV1 {
  readonly revision: 1;
  readonly outcome: "catalog";
  readonly basis: SourceTargetBasisV1;
  readonly result: ApplicationCatalogResultV1;
}

export type ApplicationProjectionReplyV1 =
  | ApplicationProjectionReadReplyV1
  | ApplicationProjectionGraphReplyV1
  | ApplicationProjectionWriteOutcomeV1
  | ApplicationProjectionRebaseReplyV1
  | ApplicationProjectionElementReplyV1
  | ApplicationProjectionCatalogReplyV1
  | ApplicationProjectionCheckReplyV1
  | ApplicationSourceListReplyV1
  | ApplicationSourceReadReplyV1
  | ApplicationSourceAssetsReplyV1
  | ApplicationProjectionRefusalV1;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid projection ${what}`);
  return value as Record<string, unknown>;
}
function exact(
  v: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(v);
  return (
    required.every((key) => Object.hasOwn(v, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

/** Owns a read body: exactly `{request}` with an object. The service owns the request's fields. */
export function parseApplicationProjectionReadRequestV1(
  value: unknown,
): ApplicationProjectionReadRequestV1 {
  const v = record(value, "read request");
  if (!exact(v, ["request"])) throw new TypeError("Invalid projection read request");
  return Object.freeze({ request: record(v.request, "read request") });
}

/** Owns a graph body: exactly `{}`. */
export function parseApplicationProjectionGraphRequestV1(
  value: unknown,
): Readonly<Record<string, never>> {
  if (!exact(record(value, "graph request"), []))
    throw new TypeError("Invalid projection graph request");
  return Object.freeze({});
}

/** Owns an element body: exactly `{address}`, a handle string or an object. The service owns the address. */
export function parseApplicationProjectionElementRequestV1(value: unknown): {
  readonly address: unknown;
} {
  const v = record(value, "element request");
  if (!exact(v, ["address"]) || (typeof v.address !== "string" && !object(v.address)))
    throw new TypeError("Invalid projection element request");
  return Object.freeze({ address: v.address });
}

/** Owns a catalog body: exactly `{query}` with an object. The service owns the query's fields. */
export function parseApplicationProjectionCatalogRequestV1(value: unknown): {
  readonly query: Readonly<Record<string, unknown>>;
} {
  const v = record(value, "catalog request");
  if (!exact(v, ["query"])) throw new TypeError("Invalid projection catalog request");
  return Object.freeze({ query: record(v.query, "catalog query") });
}

/**
 * Owns a source listing body's keys: only `pathPrefix`, `cursor` and `limit`. Their values are
 * typed for the caller and checked by the tool, which refuses another type.
 */
export function parseApplicationSourceListRequestV1(
  value: unknown,
): ApplicationSourceListRequestV1 {
  const v = record(value, "source list request");
  if (!exact(v, [], ["pathPrefix", "cursor", "limit"]))
    throw new TypeError("Invalid source list request");
  return Object.freeze({ ...v }) as ApplicationSourceListRequestV1;
}

/**
 * Owns a source read body's keys: `path`, and optionally `startLine` and `lineCount`. Their values
 * are typed for the caller and checked by the tool, which refuses another type.
 */
export function parseApplicationSourceReadRequestV1(
  value: unknown,
): ApplicationSourceReadRequestV1 {
  const v = record(value, "source read request");
  if (!exact(v, ["path"], ["startLine", "lineCount"]))
    throw new TypeError("Invalid source read request");
  return Object.freeze({ ...v }) as unknown as ApplicationSourceReadRequestV1;
}

/** Owns an asset listing body: exactly `{}`. */
export function parseApplicationSourceAssetsRequestV1(value: unknown): Record<string, never> {
  if (Object.keys(record(value, "source assets request")).length > 0)
    throw new TypeError("Invalid source assets request");
  return Object.freeze({});
}

/** Owns an asset read body: exactly `{path}`, a string. */
export function parseApplicationSourceAssetRequestV1(
  value: unknown,
): ApplicationSourceAssetRequestV1 {
  const v = record(value, "source asset request");
  if (!exact(v, ["path"]) || typeof v.path !== "string")
    throw new TypeError("Invalid source asset request");
  return Object.freeze({ path: v.path });
}

/**
 * Owns a write body's envelope: exact keys, a bounded `requestId`, a `basis` object, a non-empty
 * list of objects and an optional `confirmation` object. The service owns the basis, the
 * confirmation, each operation's kind and fields.
 */
export function parseApplicationProjectionWriteRequestV1(value: unknown): {
  readonly requestId: string;
  readonly basis: unknown;
  readonly operations: readonly unknown[];
  readonly confirmation?: unknown;
} {
  const v = record(value, "write request");
  if (
    !exact(v, ["requestId", "basis", "operations"], ["confirmation"]) ||
    typeof v.requestId !== "string" ||
    v.requestId.length === 0 ||
    v.requestId.length > APPLICATION_PROJECTION_REQUEST_ID_MAX_LENGTH_V1 ||
    !Array.isArray(v.operations) ||
    v.operations.length === 0
  ) {
    throw new TypeError("Invalid projection write request");
  }
  record(v.basis, "write basis");
  for (const operation of v.operations) record(operation, "write operation");
  if (v.confirmation !== undefined) record(v.confirmation, "write confirmation");
  return Object.freeze({
    requestId: v.requestId,
    basis: v.basis,
    operations: Object.freeze([...v.operations]),
    ...(v.confirmation === undefined ? {} : { confirmation: v.confirmation }),
  });
}

/** Owns a check body's envelope: exactly `{basis, operation}`, both objects. The service owns both. */
export function parseApplicationProjectionCheckRequestV1(value: unknown): {
  readonly basis: unknown;
  readonly operation: unknown;
} {
  const v = record(value, "check request");
  if (!exact(v, ["basis", "operation"])) throw new TypeError("Invalid projection check request");
  record(v.basis, "check basis");
  record(v.operation, "check operation");
  return Object.freeze({ basis: v.basis, operation: v.operation });
}

/**
 * Owns a rebase body's envelope: exactly `{to, addresses}`, `to` an object and 1 to
 * {@link APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1} address objects. The service owns the
 * basis and each address.
 */
export function parseApplicationProjectionRebaseRequestV1(value: unknown): {
  readonly to: unknown;
  readonly addresses: readonly unknown[];
} {
  const v = record(value, "rebase request");
  if (
    !exact(v, ["to", "addresses"]) ||
    !Array.isArray(v.addresses) ||
    v.addresses.length === 0 ||
    v.addresses.length > APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1
  ) {
    throw new TypeError("Invalid projection rebase request");
  }
  record(v.to, "rebase basis");
  for (const address of v.addresses) record(address, "rebase address");
  return Object.freeze({ to: v.to, addresses: Object.freeze([...v.addresses]) });
}

const object = (value: unknown) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
// A gate diagnostic's optional keys (`GateDiagnostic`, `@karst/authoring`) travel unchanged.
const DIAGNOSTIC_OPTIONAL_KEYS = [
  "node",
  "file",
  "line",
  "col",
  "expected",
  "actual",
  "tsCode",
  "params",
  "repair",
];
function diagnostic(value: unknown): boolean {
  const d = record(value, "diagnostic");
  if (
    !exact(d, ["code", "fault", "message"], DIAGNOSTIC_OPTIONAL_KEYS) ||
    typeof d.code !== "string" ||
    !/^KST_[A-Z0-9_]+$/u.test(d.code) ||
    (d.fault !== "user" && d.fault !== "system") ||
    typeof d.message !== "string"
  )
    return false;
  if (d.params !== undefined && !object(d.params)) return false;
  if (d.repair === undefined) return true;
  const repair = record(d.repair, "repair");
  return (
    exact(repair, ["id"], ["params"]) &&
    typeof repair.id === "string" &&
    (repair.params === undefined || object(repair.params))
  );
}
/** Whether `value` is a list of diagnostics as replies carry them. */
export const isApplicationProjectionDiagnosticsV1 = (value: unknown): boolean =>
  Array.isArray(value) && value.every(diagnostic);
const diagnostics = isApplicationProjectionDiagnosticsV1;
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
/** A confirmation's own fields; its misfits, questions and answers are the service's, served as history serves them. */
function confirmation(value: unknown): boolean {
  if (!object(value)) return false;
  const c = value as Record<string, unknown>;
  return (
    exact(
      c,
      ["operationId", "assessmentId", "reasons"],
      ["misfits", "renameQuestions", "renames"],
    ) &&
    typeof c.operationId === "string" &&
    typeof c.assessmentId === "string" &&
    strings(c.reasons) &&
    (c.misfits === undefined || Array.isArray(c.misfits)) &&
    (c.renameQuestions === undefined || Array.isArray(c.renameQuestions)) &&
    (c.renames === undefined || object(c.renames))
  );
}

/**
 * Owns a reply's envelope for the route at `path`: its outcome, exact keys and diagnostics. The
 * projection content is the service's, served from the same contract, and is not checked again.
 */
export function parseApplicationProjectionReplyV1(
  path: ApplicationProjectionPathV1,
  value: unknown,
): ApplicationProjectionReplyV1 {
  const v = record(value, "reply");
  const sourceRows =
    path === APPLICATION_PROJECTION_PATHS_V1.sourceList
      ? (["listed", "files"] as const)
      : path === APPLICATION_PROJECTION_PATHS_V1.sourceRead
        ? (["read", "rows"] as const)
        : undefined;
  if (
    sourceRows !== undefined &&
    v.protocolRevision === 2 &&
    v.outcome === sourceRows[0] &&
    exact(v, [
      "protocolRevision",
      "outcome",
      "acceptedHead",
      sourceRows[1],
      "diagnostics",
      "nextCursor",
    ]) &&
    object(v.acceptedHead) &&
    Array.isArray(v[sourceRows[1]]) &&
    (v.nextCursor === null || typeof v.nextCursor === "string")
  ) {
    return value as ApplicationSourceListReplyV1 | ApplicationSourceReadReplyV1;
  }
  if (v.revision !== 1) throw new TypeError("Invalid projection reply");
  if (
    (v.outcome === "refused" || v.outcome === "uncertain") &&
    exact(v, ["revision", "outcome", "diagnostics"], ["basis", "application"]) &&
    diagnostics(v.diagnostics) &&
    (v.diagnostics as unknown[]).length > 0
  ) {
    return value as ApplicationProjectionRefusalV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.sourceAssets &&
    v.outcome === "assets" &&
    exact(v, ["revision", "outcome", "assets"]) &&
    Array.isArray(v.assets)
  ) {
    return value as ApplicationSourceAssetsReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.read &&
    v.outcome === "read" &&
    exact(v, ["revision", "outcome", "basis", "result"]) &&
    object(v.basis) &&
    object(v.result)
  ) {
    return value as ApplicationProjectionReadReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.graph &&
    v.outcome === "graph" &&
    exact(v, ["revision", "outcome", "basis", "graph", "areaDiagnostics"]) &&
    object(v.basis) &&
    object(v.graph) &&
    Array.isArray(v.areaDiagnostics)
  ) {
    return value as ApplicationProjectionGraphReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.write &&
    (v.outcome === "saved" || v.outcome === "unchanged") &&
    exact(v, ["revision", "outcome", "basis", "application", "diagnostics"]) &&
    object(v.basis) &&
    object(v.application) &&
    diagnostics(v.diagnostics)
  ) {
    return value as ApplicationProjectionWriteReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.write &&
    v.outcome === "confirmation-required" &&
    exact(v, ["revision", "outcome", "basis", "confirmation", "diagnostics"]) &&
    object(v.basis) &&
    confirmation(v.confirmation) &&
    diagnostics(v.diagnostics)
  ) {
    return value as ApplicationProjectionConfirmationReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.rebase &&
    v.outcome === "rebased" &&
    exact(v, ["revision", "outcome", "basis", "sites"]) &&
    object(v.basis) &&
    Array.isArray(v.sites) &&
    v.sites.every(
      (site) => object(site) && typeof (site as { outcome?: unknown }).outcome === "string",
    )
  ) {
    return value as ApplicationProjectionRebaseReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.element &&
    v.outcome === "element" &&
    exact(v, ["revision", "outcome", "basis", "element"]) &&
    object(v.basis) &&
    object(v.element)
  ) {
    return value as ApplicationProjectionElementReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.catalog &&
    v.outcome === "catalog" &&
    exact(v, ["revision", "outcome", "basis", "result"]) &&
    object(v.basis) &&
    object(v.result)
  ) {
    return value as ApplicationProjectionCatalogReplyV1;
  }
  if (
    path === APPLICATION_PROJECTION_PATHS_V1.check &&
    v.outcome === "ok" &&
    exact(v, ["revision", "outcome", "basis"]) &&
    object(v.basis)
  ) {
    return value as ApplicationProjectionCheckReplyV1;
  }
  throw new TypeError("Invalid projection reply");
}
