/**
 * Wire shapes of the NF operation subset.
 *
 * Operation names, named references, aliases and batch order follow the public
 * NF operation contract. Differences: an unnamed target is an NF node handle
 * `{kind: "node", path, id}` naming a content id of the observed module, and an
 * operand is TSX source text or an already-lowered NF fragment. There is no
 * `expect` basis; staleness is the caller's basis check plus node handles.
 */
import type {
  AssemblyRecordV1,
  CatalogRecordResolverV1,
  JsonValue,
  NormKind,
  NormNode,
  RoutingConfigurationV1,
} from "@karst/nf-core";

import type { NormFile } from "../project";
import type { Repair } from "../proto";

export interface NfModuleRefV1 {
  readonly kind: "module";
  readonly path: string;
}
export interface NfComponentRefV1 {
  readonly kind: "component";
  readonly path: string;
  readonly name: string;
}
/** Target-internal route reference; public adapters authenticate its source-bound address first. */
export interface NfRouteRefV1 {
  readonly kind: "route";
  readonly path: string;
  readonly fullPath: string;
  readonly occurrence?: readonly number[];
}
export type NfDeclarationRefV1 =
  | {
      readonly kind: "declaration";
      readonly scope: "module";
      readonly path: string;
      readonly name: string;
    }
  | {
      readonly kind: "declaration";
      readonly scope: "component";
      readonly path: string;
      readonly component: string;
      readonly name: string;
    };
/**
 * One node of the observed module, named by its content id. `occurrence`, the node's child-index
 * path from the module root (an authenticated address's roster occurrence), picks one of several
 * nodes with that id; without it a repeated id refuses `ambiguous-node`.
 */
export interface NfNodeHandleV1 {
  readonly kind: "node";
  readonly path: string;
  readonly id: string;
  readonly occurrence?: readonly number[];
}
/** Batch-local name defined by an earlier operation's `as`. */
export interface NfAliasV1 {
  readonly kind: "alias";
  readonly name: string;
}
/**
 * A text-position handle: an address handle string or an `ExpressionRef`.
 * Accepted by the types only so that it refuses with a code (`text-handle`).
 */
export type NfTextHandleV1 = string | { readonly kind: "expression" };

export type NfOwnerV1 =
  | NfModuleRefV1
  | NfComponentRefV1
  | NfNodeHandleV1
  | NfAliasV1
  | NfTextHandleV1;
export type NfPlacementV1 =
  | { readonly kind: "start" }
  | {
      readonly kind: "before" | "after";
      readonly target:
        | NfDeclarationRefV1
        | NfComponentRefV1
        | NfNodeHandleV1
        | NfAliasV1
        | NfTextHandleV1;
    };
export type NfDeclarationTargetV1 =
  | NfDeclarationRefV1
  | NfNodeHandleV1
  | NfAliasV1
  | NfTextHandleV1;
export type NfElementTargetV1 = NfNodeHandleV1 | NfAliasV1 | NfTextHandleV1;
export type NfJsxContainerV1 = NfComponentRefV1 | NfElementTargetV1;
export type NfJsxPlacementV1 =
  | { readonly kind: "first" }
  | { readonly kind: "last" }
  | { readonly kind: "before" | "after"; readonly sibling: NfElementTargetV1 };
export type NfExpressionTargetV1 = NfNodeHandleV1 | NfAliasV1 | NfTextHandleV1;
export type NfImportBindingV1 =
  | {
      readonly kind: "project";
      readonly declaration: NfComponentRefV1 | Extract<NfDeclarationRefV1, { scope: "module" }>;
      readonly localName?: string;
    }
  | {
      readonly kind: "package";
      readonly packageName: string;
      readonly exportName: string;
      readonly localName?: string;
      readonly mode?: "value" | "type";
    };

/** Structural NF; ids, when present, are ignored and recomputed. */
export interface NfFragmentNodeV1 {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly NfFragmentNodeV1[];
  readonly exported?: true;
  readonly defaultExport?: true;
}

/**
 * Operand content: TSX source (lowered in context with the project normalizer)
 * or already-lowered NF, such as a template fill. NF must be the form
 * normalization gives that code at its destination.
 */
export type NfOperandV1 =
  | string
  | { readonly kind: "nf"; readonly nodes: readonly NfFragmentNodeV1[] };

export interface NfInstanceMemberAddressV1 {
  readonly key: string;
  readonly use: number;
}
export interface NfInstanceNodeEndpointV1 {
  readonly member: NfInstanceMemberAddressV1;
  readonly filledPath: readonly number[];
}
/** Exact physical nodes joined by the host from pinned template origins. */
export interface NfInstanceNodePairV1 {
  readonly previous: NfInstanceNodeEndpointV1;
  readonly next: NfInstanceNodeEndpointV1;
}

/**
 * An area record, written as one line of canonical JSON with its fields in
 * this order. `slug` and `parent` follow the slug grammar `[a-z][a-z0-9-]*`.
 */
export interface NfAreaRecordV1 {
  readonly slug: string;
  readonly name?: string;
  readonly parent?: string;
  readonly description?: string;
}

/** One new field of a collection: its name beside the members of its `collection()` descriptor, as JSON. */
export interface NfCollectionFieldV1 {
  readonly name: string;
  readonly [member: string]: JsonValue;
}

export type NfOperationV1 =
  /**
   * Without `parent`, the page goes under the single top-level pathless layout that renders
   * children, else at the top level. `link` adds `{ label, href }` to the nearest ancestor
   * layout's literal AppNav `items`; a parameterized path gets no link. Without `label`, or with
   * one an item of that menu has, it is derived from the final full path (`routeLinkLabelV1`),
   * numbering included, and numbered from 2 when an item has that one too
   * (`routeLinkFreeLabelV1`). `record` names the
   * collection of a record page: the row gets `info: { record }` only when `:id` is the final full
   * path's only parameter. `list` names the collection of a list page: a full path
   * without parameters gets `info: { list }`, which `listHref` publishes. A project without a
   * `createRouter` table refuses KST_ROUTER_TABLE_MISSING. A taken full path numbers a `derived` path's static
   * prefix (`/tasks-2`, `/tasks-2/:id`) and refuses an explicit one; with `taken: "refuse"` (a page
   * over a collection its fill reuses) it refuses KST_SOURCE_REQUEST_INVALID `invalid-path` whose `expected` names
   * the free numbered path.
   */
  | {
      readonly kind: "route.create";
      readonly path: string;
      readonly component: NfComponentRefV1;
      readonly parent?: NfRouteRefV1 | NfNodeHandleV1;
      readonly derived?: boolean;
      readonly taken?: "refuse";
      readonly link?: { readonly label?: string };
      readonly record?: string;
      readonly list?: string;
    }
  /** Wraps the top-level rows in one pathless `{ component, children }` row; full paths are unchanged. */
  | { readonly kind: "route.layout"; readonly component: NfComponentRefV1 }
  /**
   * The inverse of `route.create`: removes the one route row whose component is `component`. When
   * the row has its own static `path` and no other row keeps its full path, every `{ label, href }`
   * item for that path goes from the menu `route.create` links it in. The routes module's import
   * of the component goes after the batch when nothing else reads it. A row with child routes
   * refuses KST_REMOVAL_LEAVES_DEPENDENTS `child-routes`; a menu that cannot be read refuses KST_REMOVAL_LEAVES_DEPENDENTS `menu`. A comment
   * the row or a removed menu item owns, or that trails it, refuses `comment-placement`;
   * `comments: "remove"` drops it (`NfRemovedCommentsV1`).
   */
  | {
      readonly kind: "route.remove";
      readonly component: NfComponentRefV1;
      readonly comments?: NfRemovedCommentsV1;
    }
  /**
   * Sets `info.record` (with `key: "list"`, `info.list`) on the one route row whose component is
   * `component`, or clears it without `record`; an `info` left empty goes. An absent or
   * repeated row, or an `info` that is not an object literal of keyed properties, refuses `target`.
   * Project-service admission checks an `info.record` value.
   */
  | {
      readonly kind: "route.record";
      readonly component: NfComponentRefV1;
      readonly record?: string;
      readonly key?: "record" | "list";
    }
  /**
   * The menu item `route.create`'s `link` adds, for the one existing route row whose component is
   * `component`, labeled as `route.create` labels it, with its result's `link` as `route.create`
   * reports it. A batch plan links the
   * pages it creates this way, after its other entries. An absent or repeated row refuses `target`.
   */
  | { readonly kind: "route.link"; readonly component: NfComponentRefV1; readonly label?: string }
  | { readonly kind: "module.create"; readonly path: string; readonly as?: string }
  /**
   * Removes a module that holds only imports. Declarations, another module's import of it, or an
   * assembly record refuse KST_REMOVAL_LEAVES_DEPENDENTS `declarations`, `importers` or `assembly-record`; a binding the
   * batch released does not count. A comment refuses `comment-placement`; with `comments: "remove"`
   * every comment goes with the module, except that an `@area-record` block still refuses. A
   * record an earlier `area.record.remove` of the batch removes does not count, nor does a block it
   * leaves empty; another area edit of the module earlier in the batch refuses `comment-placement`.
   */
  | {
      readonly kind: "module.remove";
      readonly path: string;
      readonly comments?: NfRemovedCommentsV1;
    }
  /**
   * Sets or replaces the module's assembly record; without `record`, removes it. A module that
   * holds a record is not empty, and `module.remove` refuses it KST_REMOVAL_LEAVES_DEPENDENTS `assembly-record`.
   */
  | {
      readonly kind: "module.assembly.set";
      readonly module: NfModuleRefV1;
      readonly record?: AssemblyRecordV1;
    }
  | {
      readonly kind: "module.import.ensure";
      readonly module: NfModuleRefV1;
      readonly binding: NfImportBindingV1;
    }
  /**
   * Area tags: comment edits that leave the NF as it
   * is and every byte outside the edited comments as written. Only `tag: "area"` is accepted, and
   * `value` is a slug. A node target is a module declaration and takes an attached tag: the
   * declaration's attached JSDoc block gains the tag as a line, its other `@area` lines go, and a
   * declaration without one (or whose only attached block is a catalog marker) gets a new
   * `/** @area <slug> *\/` block directly above it. A module target sets the module default: the
   * first detached `@area` block is rewritten and the other detached blocks lose their `@area`
   * lines, or a new block goes after the file header, followed by an empty line. A line or `/* *\/`
   * comment directly above the declaration becomes detached when a new tag block goes below it,
   * and attaches again when the tag is removed. One declarator of a statement with several refuses
   * KST_SOURCE_OPERATION_INAPPLICABLE `target`; a directive attached to the target, a block that would not read back where it
   * was written, or another area block whose attachment the edit would change refuses KST_EDIT_OPERATION_REFUSED
   * `comment-placement`. An alias names a module or a module declaration created earlier in the
   * batch. Area edits apply after every code edit of the batch, to the module's final text: a node
   * target is the declaration as the batch leaves it (a replacement keeps its tag), and one the batch
   * removes refuses `target`. Internal: no tool admits it.
   */
  | {
      readonly kind: "jsdoc.tag.set";
      readonly target: NfNodeHandleV1 | NfModuleRefV1 | NfAliasV1;
      readonly tag: "area";
      readonly value: string;
    }
  /** Removes every attached (node target) or detached (module target) `@area` line; a block left empty goes. */
  | {
      readonly kind: "jsdoc.tag.remove";
      readonly target: NfNodeHandleV1 | NfModuleRefV1 | NfAliasV1;
      readonly tag: "area";
    }
  /**
   * Writes an area record into the module: the record whose slug is `replaces ?? record.slug` has
   * its JSON replaced, the rest of its block kept; without one, a detached
   * `/** @area-record {...} *\/` block goes after the file header. A module may hold several
   * records, and a module created earlier in the batch may hold only records. `replaces` naming no
   * record, or a slug two records hold, refuses KST_SOURCE_OPERATION_INAPPLICABLE `target`; a blank `name` or
   * `description` refuses KST_SOURCE_REQUEST_INVALID `request-shape`. Internal: no tool admits it.
   */
  | {
      readonly kind: "area.record.set";
      readonly module: NfModuleRefV1;
      readonly record: NfAreaRecordV1;
      readonly replaces?: string;
    }
  /**
   * Removes the area record whose slug is `slug` from the module: its record lines go, and a block
   * left empty goes. No record of `slug`, or two, refuses KST_SOURCE_OPERATION_INAPPLICABLE `target`; a slug outside the
   * grammar refuses KST_SOURCE_REQUEST_INVALID `request-shape`. Internal: no tool admits it.
   */
  | { readonly kind: "area.record.remove"; readonly module: NfModuleRefV1; readonly slug: string }
  /**
   * Appends `fields`, last and in the order given, to the fields object of the one
   * `collection("<collection>", { ... })` declaration in `module`. The descriptor rules are the
   * collection decoder's (`collectionFieldRefusalV1`). A new field is optional, or required with a
   * default; a relationship has no default, so a new one is optional. Each descriptor is written in
   * canonical form with its members in the decoder's order. Refuses KST_COLLECTION_FIELD_ADD_REFUSED with a closed `reason`:
   * `no-declaration`, `fields-form` (the fields argument is not an object literal whose members are
   * all keyed), `name-taken` (a declared name, a stored key such as a link's `<name>Id`, a reserved
   * name, or a name the operation repeats), `required-without-default`, `missing-target` (a
   * relationship or join to a collection the revision does not declare) and `invalid-field` (any
   * other descriptor rule). The batch is never `trusted`.
   */
  | {
      readonly kind: "collection.field.add";
      readonly module: NfModuleRefV1;
      readonly collection: string;
      readonly fields: readonly NfCollectionFieldV1[];
    }
  | {
      readonly kind: "declaration.create";
      readonly owner: NfOwnerV1;
      readonly placement: NfPlacementV1;
      readonly source: NfOperandV1;
      readonly as?: string;
    }
  | {
      readonly kind: "declaration.replace";
      readonly target: NfDeclarationTargetV1;
      readonly source: NfOperandV1;
    }
  /**
   * Removes one declaration. A comment it owns or holds refuses; `comments: "remove"` drops them
   * (`NfRemovedCommentsV1`).
   */
  | {
      readonly kind: "declaration.remove";
      readonly target: NfDeclarationTargetV1;
      readonly comments?: NfRemovedCommentsV1;
    }
  /** Complete membership replacement. Common addresses retain their name, module and position. */
  | {
      readonly kind: "instance.update";
      readonly id: string;
      readonly previous: readonly {
        readonly member: NfInstanceMemberAddressV1;
        readonly target: NfNodeHandleV1;
      }[];
      readonly next: readonly {
        readonly member: NfInstanceMemberAddressV1;
        readonly source: NfOperandV1;
        readonly owner?: NfModuleRefV1;
        readonly placement?: NfPlacementV1;
      }[];
      readonly nodePairs: readonly NfInstanceNodePairV1[];
      /** Only explicit replacement may discard comments on code with no successor. */
      readonly discardEdits?: true;
    }
  | {
      readonly kind: "jsx.insert";
      readonly parent: NfJsxContainerV1;
      readonly placement: NfJsxPlacementV1;
      readonly source: NfOperandV1;
      readonly as?: string;
    }
  | {
      readonly kind: "jsx.replace";
      readonly target: NfElementTargetV1;
      readonly source: NfOperandV1;
    }
  /**
   * Removes one JSX element or fragment that is the content of an element or fragment. A target
   * held by anything else refuses `jsx-holder`; one between two texts refuses `joined-text`; a
   * comment it holds or that trails it refuses `comment-placement`; `comments: "remove"` drops them
   * (`NfRemovedCommentsV1`).
   */
  | {
      readonly kind: "jsx.remove";
      readonly target: NfElementTargetV1;
      readonly comments?: NfRemovedCommentsV1;
    }
  /**
   * Moves one JSX element or fragment that is the content of an element or fragment to `placement`
   * in `parent`, in its module or another. Its text keeps its line breaks,
   * re-indented. Each name it reads keeps its binding or the move refuses `capture`. In another
   * module, an import or exported module declaration of the source is imported, and a local
   * binding refuses. An unexported module declaration it reads moves along when no code that stays
   * reads it and it reads nothing at load time but package imports, globals and other moving
   * declarations, carrying its own reads the same way; otherwise the source exports it. A
   * moved declaration evaluates when the destination module loads, before the destination's own
   * code. Relative `import("…")` specifiers are spelled from the destination. An export the
   * project reads meaning from refuses `reserved-export`; a new import that closes an import cycle
   * in which a module reads another as it loads refuses `import-cycle`. A destination no function
   * holds (JSX evaluated as its module loads) refuses `load-time-holder`. The result's
   * `declarations` names each. A prop or `<For>` item read keeps its component or
   * template, so it refuses `capture` in another module, or where it would read another one. The
   * current position is `unchanged`; a destination inside the target refuses `placement`. The
   * source refuses as for `jsx.remove`, except that a comment inside the target moves with it. A
   * handle to the target or inside it refuses `moved` after a move to another module; an alias
   * follows it. The executor carries no state: after the save the runtime usually keeps the
   * element's component state for a move within one parent and starts it fresh in another parent.
   */
  | {
      readonly kind: "jsx.move";
      readonly target: NfElementTargetV1;
      readonly parent: NfJsxContainerV1;
      readonly placement: NfJsxPlacementV1;
    }
  /**
   * Sets one explicit attribute of an element. An existing attribute keeps its place; a missing one
   * goes after the element's last attribute, spreads included, so a spread before it no longer
   * supplies the name. The effective value is not claimed: a spread after an existing attribute
   * still wins. The value lowers as an `expression.replace` of an attribute's value does;
   * `className` names `class`. A fragment target refuses `jsx-form`.
   */
  | {
      readonly kind: "jsx.property.set";
      readonly target: NfElementTargetV1;
      readonly name: string;
      readonly valueExpression: NfOperandV1;
    }
  /**
   * Removes one explicit attribute of an element; `className` names `class`. Without one, it
   * refuses `spread-property` when a spread may supply the name and `absent-property` otherwise.
   * The effective value is not claimed: a spread may still supply the name. A comment at the
   * attribute refuses `comment-placement`; a fragment target refuses `jsx-form`.
   */
  | {
      readonly kind: "jsx.property.remove";
      readonly target: NfElementTargetV1;
      readonly name: string;
    }
  /**
   * Sets the text of an element whose content is one text child, or is empty. `text` is the
   * rendered text, not JSX source: `<` and `{` are text. A fragment target or any other content
   * refuses `jsx-form`. A text that normalization gives no `JsxText` for refuses
   * `unsupported-construct`: an empty text, a lone surrogate, a text that prints with a character
   * reference under a raw-text element (`<style>`, `<script>`), and a text holding a catalog marker
   * comment.
   */
  | {
      readonly kind: "jsx.content.set";
      readonly target: NfElementTargetV1;
      readonly content: { readonly kind: "text"; readonly text: string };
    }
  | {
      readonly kind: "expression.replace";
      readonly target: NfExpressionTargetV1;
      readonly source: NfOperandV1;
    }
  /**
   * Inserts one expression as an element of the array literal `target`, so the edit names only the
   * new element: `first`, `last`, or `before`/`after` a node handle to one of the array's own
   * elements. A target that is not an array literal refuses `expression`; a sibling that is not one
   * of its elements refuses `placement`; an operand that is not one expression refuses
   * `expression`. Internal: no tool admits it.
   */
  | {
      readonly kind: "expression.element.insert";
      readonly target: NfExpressionTargetV1;
      readonly placement: NfJsxPlacementV1;
      readonly source: NfOperandV1;
    }
  /**
   * Sets the member `key` of the object literal `target` to the JSON literal `value`: its value is
   * replaced, or a new member goes last; without `value` the member is removed (unchanged when
   * absent). The object's other members, layout and comments stay. A target that is not an object
   * literal refuses `expression`. Internal: no tool admits it.
   */
  | {
      readonly kind: "expression.property.set";
      readonly target: NfExpressionTargetV1;
      readonly key: string;
      readonly value?: JsonValue;
    }
  | NfRefactorOperationV1;

/**
 * Refactor operations. Each edits every use of a name
 * across the project, on the project reference analysis (`projectReferencesV1`). A refactor
 * operation is its batch's only operation; beside another it refuses KST_SOURCE_REQUEST_INVALID `request-shape`.
 * Its result reports the basis nodes it edits as `sites`.
 */
export type NfRefactorOperationV1 =
  /**
   * Renames a binding. `target` is the declaration statement: a module declaration, a component, a
   * collection declaration, or a component-local declaration. `binding` picks one name of a
   * declaration that binds several. With `parameter`, renames a parameter of a module-scope
   * function or component: any name it binds, a destructured parameter's included. `binding`
   * given beside `parameter` must equal it. With `prop`, renames a component's prop.
   */
  | {
      readonly kind: "rename";
      readonly target: NfNodeHandleV1;
      readonly name: string;
      readonly binding?: string;
      readonly parameter?: string;
      readonly prop?: string;
    }
  /**
   * Adds a parameter to a module-scope function (`placement` required) or a prop to a component
   * (`placement` refused). `value` is closed TSX source lowered at each call site or JSX use.
   */
  | {
      readonly kind: "parameter.add";
      readonly target: NfNodeHandleV1;
      readonly name: string;
      readonly type: string;
      readonly value?: string;
      readonly optional?: boolean;
      readonly placement?: NfParameterPlacementV1;
    }
  /** Removes a parameter of a module-scope function, or a prop of a component, and its argument at every use. */
  | { readonly kind: "parameter.remove"; readonly target: NfNodeHandleV1; readonly name: string }
  /**
   * Moves one JSX element into a new component `name` and renders `<name …/>` in its place; each
   * capture becomes a prop. `types` names a prop's type text, which skips the type lookup.
   */
  | {
      readonly kind: "component.extract";
      readonly target: NfElementTargetV1;
      readonly name: string;
      readonly destination: NfExtractDestinationV1;
      readonly types?: Readonly<Record<string, string>>;
    };

export const NF_REFACTOR_OPERATION_KINDS_V1 = Object.freeze([
  "rename",
  "parameter.add",
  "parameter.remove",
  "component.extract",
] as const);

export function isNfRefactorOperationV1(operation: {
  readonly kind: string;
}): operation is NfRefactorOperationV1 {
  return (NF_REFACTOR_OPERATION_KINDS_V1 as readonly string[]).includes(operation.kind);
}

/** A function parameter position: first, last, or beside a named simple parameter. */
export type NfParameterPlacementV1 =
  | { readonly kind: "first" }
  | { readonly kind: "last" }
  | { readonly kind: "before" | "after"; readonly parameter: string };

export type NfExtractDestinationV1 =
  | { readonly kind: "new-module"; readonly path: string }
  | {
      readonly kind: "existing-module";
      readonly module: NfModuleRefV1;
      readonly placement: NfPlacementV1;
    };

/**
 * The host's type lookup for `component.extract`. `binding` is a capture's binder,
 * `uses` the NF paths of its reads inside the element, all in the basis module at `path`.
 */
export interface NfTypeRequestV1 {
  readonly path: string;
  readonly binding: readonly number[];
  readonly uses: readonly (readonly number[])[];
  /** The module the type is written in: its own module-scope types need no export there. */
  readonly destination?: string;
}

export type NfTypeImportOriginV1 = { readonly project: string } | { readonly package: string };

export type NfTypeAnswerV1 =
  | {
      readonly kind: "type";
      readonly text: string;
      readonly imports: readonly { readonly name: string; readonly from: NfTypeImportOriginV1 }[];
    }
  /**
   * `unmapped`: the host cannot locate the request's binder or uses in the basis text (a binder or
   * read form its port does not map).
   */
  | { readonly kind: "untyped"; readonly reason: "any" | "mixed" | "unexported" | "unmapped" };

/**
 * A basis node a refactor operation edits, for the host's template instance checks:
 * `node` changes the node itself, `subtree` takes it with everything in it, `position` marks where
 * an element goes, `attribute` removes one attribute (`name`) of an element.
 */
export interface NfEditedSiteV1 {
  readonly path: string;
  readonly occurrence: readonly number[];
  readonly change:
    | { readonly kind: "node" | "subtree" | "position" }
    | { readonly kind: "attribute"; readonly name: string };
}

/**
 * `"remove"` on a removal: the comments in the removed code go
 * with it, where a removal otherwise refuses them. Those are the comments owned or anchored inside
 * the removed node, and an expression or JSX comment that trails it on its line. A scoped note of
 * the enclosing statement list anchored at a removed statement stays, anchored after the statement
 * before it, else before the one after it. Every other comment stays, and one that would lose its
 * place refuses `comment-placement` as without the flag: a note anchored at the removed node from
 * outside it, and a file header directive the removed code owns. Internal: no tool admits it.
 */
export type NfRemovedCommentsV1 = "remove";

export interface NfOperationsInputV1 {
  /**
   * The owner's record store, for root markers in operand source; the caller prefetches the
   * digests the operand texts name.
   */
  readonly catalogRecords: CatalogRecordResolverV1;
  /** Host-owned catalog membership, identical to the source normalizer's. */
  readonly catalogMembership?: ReadonlySet<string>;
  /**
   * The configured entry module, which route operations read and a move to another module keeps
   * selecting the same client entry. Null: the files select no client entry (a program
   * publishes each exported component, which its host guards), so a move does not check one.
   */
  readonly entryPath?: string | null;
  /** Every module of the observed revision. Never mutated. */
  readonly files: readonly NormFile[];
  readonly operations: readonly NfOperationV1[];
  /**
   * The project's `authoring.autoReprint`: every changed
   * module is printed whole in canonical form, none is spliced.
   */
  readonly reprint?: boolean;
  /**
   * Called once with every module as the operations leave it, before anything prints: each root
   * instance marker (an `Instance` metadata node) of a changed module whose content id the map
   * names is replaced by its value, as if the operands had carried it. The catalog writes the
   * seals it reads off those trees this way.
   */
  readonly reseal?: (files: readonly NormFile[]) => ReadonlyMap<string, NormNode>;
  /**
   * The admission configuration's `routing`. Under `pages: "files"` the
   * pages are files, and route operations, which edit a `createRouter` table, refuse.
   */
  readonly routing?: RoutingConfigurationV1;
  /** The host's type lookup, read only by `component.extract`. */
  readonly typeOf?: (request: NfTypeRequestV1) => NfTypeAnswerV1;
}

export type NfResultRefV1 = NfModuleRefV1 | NfNodeHandleV1;

export interface NfOperationResultV1 {
  readonly index: number;
  readonly status: "created" | "changed" | "unchanged";
  /** Surviving final units only. */
  readonly refs?: readonly NfResultRefV1[];
  /** Comments of a replaced declaration relocated to scoped notes after it. */
  readonly commentsScoped?: number;
  /**
   * A `route.create` with `link`, or a `route.link`, for a static path: `added` when this operation added the menu item,
   * `listed` when the menu already had the href, `absent` when no menu links the page.
   */
  readonly link?: "added" | "listed" | "absent";
  /**
   * A `jsx.move` to another module: each name of a module declaration of `from` that the moved
   * code reads without an export. `moved`: its declaration moved to `to` with the element, since
   * nothing that stays read it. `exported`: `from` now exports it, and `to` imports it.
   */
  readonly declarations?: readonly NfMovedDeclarationV1[];
  /** A refactor operation: each basis node it edits. */
  readonly sites?: readonly NfEditedSiteV1[];
}

/** One name of a module declaration that a `jsx.move` to another module carried. */
export interface NfMovedDeclarationV1 {
  /** The declared name; a destructured declaration reports each of its names. */
  readonly name: string;
  /** `moved`: the declaration now lives in `to`. `exported`: it stays in `from`, which exports it, and `to` imports it. */
  readonly change: "moved" | "exported";
  /** The source module's path. */
  readonly from: string;
  /** The destination module's path. */
  readonly to: string;
}

/** One replaced range of a module's observed text. */
export interface NfSpliceHunkV1 {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface NfChangedModuleV1 {
  readonly path: string;
  /** Created by this batch; also an input path the batch removed and created again. */
  readonly created: boolean;
  readonly file: NormFile;
  /**
   * The module's text: its observed text with only the changed units rewritten, or its
   * canonical print with retained comments reinserted for a created or reprinted module.
   */
  readonly text: string;
  /** The replaced ranges of the observed text, for a spliced module. */
  readonly hunks?: readonly NfSpliceHunkV1[];
  /** For an observed module printed whole: the guard that kept it from being spliced. */
  readonly reprinted?: string;
  /**
   * For an observed module: the observed nodes whose identity a matcher could lose to this batch's
   * edits, each with where the batch left it. These are the ancestors and the children of each
   * edited child list and each node a `jsx.move` moved within the module. A node the batch removed
   * or replaced has no row.
   */
  readonly kept?: readonly NfKeptNodeV1[];
}

/** One observed node a batch kept: its observed occurrence and id, and its final ones. */
export interface NfKeptNodeV1 {
  readonly observed: readonly number[];
  readonly observedId: string;
  readonly occurrence: readonly number[];
  readonly id: string;
  /**
   * The batch edited the node's child list: each observed child it left is kept too, or
   * `replaced`, so an observed child with no row is one it removed.
   */
  readonly holder?: true;
  /**
   * The batch replaced the node in place: `id` is its replacement's. A place, not a kept node: no
   * operation pair, and no removal below it.
   */
  readonly replaced?: true;
}

/** A coded refusal: KST_EDIT_OPERATION_REFUSED, KST_SOURCE_OPERATION_INAPPLICABLE, KST_SOURCE_TARGET_STALE, KST_SOURCE_REQUEST_INVALID, KST_REMOVED_MEMBER_STILL_REFERENCED, KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE, KST_REMOVAL_LEAVES_DEPENDENTS, KST_COLLECTION_FIELD_ADD_REFUSED, or a normalization code from operand lowering. */
export interface NfOperationDiagnosticV1 {
  readonly code: string;
  readonly message: string;
  readonly repair: Repair;
}

export type NfOperationsOutcomeV1 =
  | {
      readonly kind: "applied";
      /**
       * `direct`: operands were lowered and attached directly to the observed NF.
       * `trusted`: every operand was a host-issued fill fragment placed by insertion.
       * `checked`: not `trusted`, no operand, and every operation in `CHECKED_OPERATIONS`
       * (`apply.ts`), so the executor's finish checks and the gate's `checkKeptProjectNfV1` refuse
       * what normalization of the written text would.
       * All three carry source tables from the canonical printer. `none`: nothing changed.
       */
      readonly verification: "direct" | "trusted" | "checked" | "none";
      /** The complete module set: unchanged input files as given, changed and created ones rebuilt. */
      readonly files: readonly NormFile[];
      readonly changed: readonly NfChangedModuleV1[];
      /**
       * Paths of observed modules `module.remove` deleted and the batch did not create again;
       * absent when none.
       */
      readonly removed?: readonly string[];
      /**
       * A `direct` outcome only: the changed modules whose own operations give `direct` by the
       * batch rule (the flags of the operations that wrote the module and of the finish checks
       * that name it). Every other changed module was written only by trusted, or only by
       * checked, operations.
       */
      readonly directPaths?: readonly string[];
      /**
       * A `direct` outcome only: the changed modules whose own operations give `trusted`, written
       * only by host-issued fill fragments, so they hold no caller content.
       */
      readonly trustedPaths?: readonly string[];
      readonly operations: readonly NfOperationResultV1[];
      readonly aliases: Readonly<Record<string, NfResultRefV1>>;
    }
  | {
      readonly kind: "refused";
      readonly index?: number;
      readonly diagnostic: NfOperationDiagnosticV1;
    };
