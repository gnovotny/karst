/**
 * The sites a declaration node's drill-down lists, and their addresses resolved back to NF node
 * handles at a basis. Both are authored site addresses of the basis
 * roster, spelled as handles (`formatAuthoredSiteHandle`):
 *
 * - an element address names an element row, resolved through the roster as the classifier
 *   resolves its element addresses;
 * - a value address names the declaration row of a value declaration (`const X = <literal>`, or a
 *   `const` initialized by `createSignal(<literal>)`, at module level or in a module-level
 *   component's body), resolved through the roster to the declaration, then through its
 *   declaration facts to the literal. Each such declaration holds one literal, so its row names it.
 *
 * A refactor entry's target resolves here too: a `decl:` or
 * `collection:` node to its declaration statement, a site address through the roster.
 *
 * Addresses hold only at the roster that issued them; any other is stale. Pure over the basis.
 */
import {
  AuthoredSiteRosterError,
  parseAuthoredSiteHandle,
  resolveAuthoredSiteAddress,
  type AuthoredSiteAddress,
  type AuthoredSiteRosterRow,
  type SourceAuthoredSiteRosterV1,
} from "@karst/atlas";
import {
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  parseApplicationNodeIdV1,
  type ApplicationNfOperationV1,
  type ApplicationNfRefactorEntryV1,
  type ApplicationRefactorOperationV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetNfEditTargetV1 } from "@karst/authoring-surface/source-target-contract";
import type { NormFile } from "@karst/nf-transform";
import type { NfNodeHandleV1 } from "@karst/nf-transform/nf-operations";
import { declarationLocalNames, moduleStatements, type DeclNode } from "@karst/nf-core";
import {
  ExprStmt,
  ImportDecl,
  InterfaceDecl,
  NamespaceImportDecl,
  TypeAliasDecl,
} from "@karst/nf-core/nodes";
import type { ApplicationProjectionCollectionV1 } from "./application-projection-inputs.js";
import { sourceValueLiteralsV1 } from "./source-element-edit.js";

/** The basis an address resolves at: its roster and its NF files. */
export interface ApplicationSiteBasisV1 {
  readonly roster: SourceAuthoredSiteRosterV1;
  readonly files: readonly NormFile[];
}

/**
 * `stale`, the KST_SOURCE_TARGET_STALE `reason` `unknown-roster`: the address names a site the
 * basis roster does not hold (another revision's address, or one of this revision's roster that
 * names no member), or no read returned it (a string that is no address). The message is whole:
 * another roster's site says to read the node again; a non-member of this roster (a dropped or
 * misspelled `#<declaration>`, or a base and an untagged short handle joined by hand) says to copy the
 * site again, short handle and base from one block of one read (`NON_MEMBER`); one no read
 * returned says where addresses come from. `wrong-kind`: the roster
 * holds it, but it is not an element (or value) site.
 */
export type ApplicationSiteRefusalV1 =
  | { readonly kind: "stale"; readonly reason: "unknown-roster"; readonly message: string }
  | { readonly kind: "wrong-kind"; readonly message: string };

/** Where a site address comes from, for one no read returned: reading again would not help. */
const ADDRESS_FROM_A_READ =
  'copy an address application_read lists instead: node "route:/" (or route:<path>) names the ' +
  'page\'s component, and node "decl:<module stem>#<Component>" with elements: true lists its ' +
  "element addresses (values: true and locals: true the others)";

/**
 * Why an address of this revision's roster names no member, and the one step that covers every
 * cause. A site is never guessed for it: the one site of its module with its site id is, when base
 * and site id come from different blocks, an element the agent did not read. A short handle under
 * another block's base refuses before this, by its `@` tag (`joinAuthoredSiteHandle`).
 */
const NON_MEMBER =
  "names no site of this revision. Copy the site again from one block of the application_read " +
  "result: the row's short handle whole (from its # or : to the end) and the base of that same " +
  'block, whose first line is "<list> <base>". If you no longer have that result, call ' +
  "application_read on the node again and copy base and short handle from the new result.";

export type ApplicationElementResolutionV1 =
  | { readonly kind: "element"; readonly element: Required<NfNodeHandleV1> }
  | ApplicationSiteRefusalV1;
export type ApplicationValueResolutionV1 =
  | {
      readonly kind: "value";
      readonly declaration: Required<NfNodeHandleV1>;
      readonly literal: Required<NfNodeHandleV1>;
    }
  | ApplicationSiteRefusalV1;

/** The NF node a roster row names: its module, content id and occurrence, which picks it among identical nodes. */
export function applicationRosterRowHandleV1(
  row: Pick<AuthoredSiteRosterRow, "ref" | "contentId" | "occurrencePath">,
): Required<NfNodeHandleV1> {
  const container = row.ref.container;
  const path =
    container.kind === "module" ? container.modulePath : container.declaration.modulePath;
  return {
    kind: "node",
    path,
    id: row.contentId,
    occurrence: row.occurrencePath.map((step) => step.index),
  };
}

/** The list `application_read` prints a site of each kind in: an element, a value, a component's local. */
type SiteList = "elements" | "values" | "locals";

/** `<module path>#<declaration>`: a declaration named by its module path, which no read prints. */
const PATH_DECLARATION = /^([^#:\s]+)#([^.#:\s]+)$/u;
/** A whole handle written with a `:` before its `#<declaration>` segment. */
const COLON_BEFORE_DECLARATION = /^(b3:[0-9a-f]{32}:[^#:]+):(#[^.#:]+(?:\.[^.#:]+)?:[^#:]+)$/u;

/**
 * Why `named`, which is no address, names no site of `list`, and where its address comes from: a
 * declaration's `decl:` id, or the `<module path>#<declaration>` spelling of one, names the read
 * that lists its sites; anything else the reads that list addresses. Refusal path only.
 */
function noAddressMessage(named: string, list: SiteList): string {
  const what = list === "elements" ? "element" : list === "values" ? "value" : "local";
  const read = (node: string) =>
    `application_read({ node: ${JSON.stringify(node)}, ${list}: true }) lists the ${what} addresses in that declaration; copy the one you mean`;
  if (parseApplicationNodeIdV1(named)?.form === "decl")
    return `${named} is a declaration's id, not ${what === "element" ? "an" : "a"} ${what} address: ${read(named)}`;
  const spelled = PATH_DECLARATION.exec(named);
  const stem = spelled === null ? undefined : applicationModuleStemV1(spelled[1]!);
  if (stem !== undefined)
    return `${named} is a module path and name, not an address: ${read(formatApplicationNodeIdV1({ form: "decl", stem, name: spelled![2]! }))}`;
  return `${named} is not an address: ${ADDRESS_FROM_A_READ}`;
}

/**
 * The `kind` row `address` names at `roster`, or its refusal. A whole handle written with a `:`
 * before its `#<declaration>` segment is read without that `:`: the corrected spelling names one
 * ref exactly, as a member or a refusal, so it can land on no other site; a refusal names the
 * string sent. Nothing else is read as a site it does not name.
 */
function rosterRow<K extends "element" | "declaration">(
  roster: SourceAuthoredSiteRosterV1,
  address: string | AuthoredSiteAddress,
  kind: K,
  list: SiteList,
): Extract<AuthoredSiteRosterRow, { readonly kind: K }> | ApplicationSiteRefusalV1 {
  try {
    const parsed = typeof address === "string" ? parseAuthoredSiteHandle(address) : address;
    return resolveAuthoredSiteAddress(roster, parsed, kind);
  } catch (error) {
    if (!(error instanceof AuthoredSiteRosterError)) throw error;
    const named = typeof address === "string" ? address : "The address";
    if (error.reason === "wrong-row-kind")
      return {
        kind: "wrong-kind",
        message: `${named} is not an ${kind} address: ${error.message}`,
      };
    if (error.reason === "malformed-address") {
      const colon = typeof address === "string" ? COLON_BEFORE_DECLARATION.exec(address) : null;
      if (colon === null)
        return { kind: "stale", reason: "unknown-roster", message: noAddressMessage(named, list) };
      const fixed = `${colon[1]}${colon[2]}`;
      const read = rosterRow(roster, fixed, kind, list);
      return "message" in read
        ? { ...read, message: read.message.replace(fixed, () => named) }
        : read;
    }
    if (error.reason === "non-member-address")
      return { kind: "stale", reason: "unknown-roster", message: `${named} ${NON_MEMBER}` };
    if (error.reason === "stale-address")
      return {
        kind: "stale",
        reason: "unknown-roster",
        message: `${named} is not an address of this basis: ${error.message}; read the node again with application_read`,
      };
    throw error;
  }
}

/** The element an element address, in its handle spelling or object form, names at `roster`. */
export function resolveApplicationElementAddressV1(
  roster: SourceAuthoredSiteRosterV1,
  address: string | AuthoredSiteAddress,
): ApplicationElementResolutionV1 {
  const row = rosterRow(roster, address, "element", "elements");
  return "message" in row ? row : { kind: "element", element: applicationRosterRowHandleV1(row) };
}

/** The value declaration and its literal that a value address names at `basis`. */
export function resolveApplicationValueAddressV1(
  basis: ApplicationSiteBasisV1,
  address: string,
): ApplicationValueResolutionV1 {
  const row = rosterRow(basis.roster, address, "declaration", "values");
  if ("message" in row) return row;
  const declaration = applicationRosterRowHandleV1(row);
  const value = sourceValueLiteralsV1(basis.files)(declaration);
  if (value === undefined) {
    return {
      kind: "wrong-kind",
      message: `${address} is not a value address: its declaration holds no literal value`,
    };
  }
  return { kind: "value", declaration, literal: value.literal };
}

/**
 * An NF node operation of `application_write` (flat form) in the host
 * form at `basis`: each address resolved to the node handle it names; a host's node handle passes
 * through. An `expression.replace` target is a value address, resolved to its literal. Every other
 * node is an element address: an element operation's, `jsx.remove`'s and `jsx.move`'s target, and
 * the move's parent and sibling. `files` is needed only for a value address. A refusal names its
 * node's `field` relative to the operation (`target`, `parent`, `placement.sibling`). The
 * operation's `scope` is kept.
 */
export function resolveApplicationNfOperationV1(
  basis: { readonly roster: SourceAuthoredSiteRosterV1; readonly files?: readonly NormFile[] },
  operation: ApplicationNfOperationV1,
):
  | { readonly kind: "resolved"; readonly operation: ApplicationNfOperationV1 }
  | (ApplicationSiteRefusalV1 & { readonly field: string }) {
  let refusal: (ApplicationSiteRefusalV1 & { readonly field: string }) | undefined;
  const node = (
    target: SourceTargetNfEditTargetV1,
    field: string,
    site: "element" | "value",
  ): Required<NfNodeHandleV1> | undefined => {
    if (typeof target !== "string") return target;
    if (site === "value" && basis.files === undefined)
      throw new TypeError("A value address resolves through the basis NF");
    const resolved =
      site === "value"
        ? resolveApplicationValueAddressV1({ roster: basis.roster, files: basis.files! }, target)
        : resolveApplicationElementAddressV1(basis.roster, target);
    if (resolved.kind === "element") return resolved.element;
    if (resolved.kind === "value") return resolved.literal;
    refusal = { ...resolved, field };
    return undefined;
  };
  const target = node(
    operation.target,
    "target",
    operation.kind === "expression.replace" ? "value" : "element",
  );
  if (target === undefined) return refusal!;
  if (operation.kind !== "jsx.move")
    return { kind: "resolved", operation: { ...operation, target } };
  const parent = node(operation.parent, "parent", "element");
  if (parent === undefined) return refusal!;
  const { placement } = operation;
  if (placement.kind === "first" || placement.kind === "last")
    return { kind: "resolved", operation: { ...operation, target, parent, placement } };
  const sibling = node(placement.sibling, "placement.sibling", "element");
  if (sibling === undefined) return refusal!;
  return {
    kind: "resolved",
    operation: { ...operation, target, parent, placement: { kind: placement.kind, sibling } },
  };
}

/** A refactor entry's target refusal: KST_SOURCE_TARGET_NOT_FOUND for a node the basis does not hold, KST_SOURCE_REQUEST_INVALID `request-shape` at the entry's `field`. */
export type ApplicationRefactorTargetRefusalV1 =
  | (ApplicationSiteRefusalV1 & { readonly field: string })
  | { readonly kind: "missing"; readonly target: string; readonly message: string }
  | {
      readonly kind: "request-shape";
      readonly field: string;
      readonly message: string;
      readonly expected?: string;
    };

/**
 * Whether a declaration row is a component-local declaration (`[component, body, statement]`), as
 * `application_read` lists under `locals` and a refactor takes by its address.
 */
export function isApplicationLocalRowV1(
  row: Pick<
    Extract<AuthoredSiteRosterRow, { readonly kind: "declaration" }>,
    "occurrencePath" | "declarations"
  >,
): boolean {
  return (
    row.occurrencePath.length === 3 &&
    row.declarations.length > 0 &&
    row.declarations.every((ref) => ref.scope === "component")
  );
}

/**
 * The index of the module statement of `file` that declares `name`, a value or a type; -1 when none
 * does. A name declared as both names its value declaration, as the roster's declaration ref does.
 */
function declaringStatement(file: NormFile, name: string): number {
  const statements = moduleStatements(file.nf);
  const value = statements.findIndex((statement) => {
    if (
      TypeAliasDecl.is(statement) ||
      InterfaceDecl.is(statement) ||
      ImportDecl.is(statement) ||
      NamespaceImportDecl.is(statement) ||
      ExprStmt.is(statement)
    )
      return false;
    return declarationLocalNames(statement as DeclNode).includes(name);
  });
  if (value >= 0) return value;
  return statements.findIndex(
    (statement) =>
      (TypeAliasDecl.is(statement) && TypeAliasDecl.name(statement) === name) ||
      (InterfaceDecl.is(statement) && InterfaceDecl.name(statement) === name),
  );
}

/**
 * A refactor entry of `application_write` in the host form at
 * `basis`, its target resolved to the NF node handle of the declaration statement or element it
 * names. A `decl:` node names the statement that declares its name (its value declaration when a
 * value and a type share it), which the rename takes as its
 * `binding` when the statement declares several and the entry gives none; a `collection:` node its
 * declaration statement, refused when a bare `collection(…)` binds no name; any other string is a
 * site address of the basis roster: a component-local declaration row for `rename` and the
 * parameter entries (`isApplicationLocalRowV1`, as `application_read` lists under `locals`; a
 * module-level declaration is named by its node id, which a refusal names), an element row for
 * `component.extract`. Which statement forms each operation takes is the executor's rule.
 */
export function lowerApplicationRefactorV1(
  basis: ApplicationSiteBasisV1 & {
    /** Each collection's declaration by collection name. */
    readonly collection: (
      name: string,
    ) => ApplicationProjectionCollectionV1["declaration"] | undefined;
  },
  operation: ApplicationRefactorOperationV1,
):
  | { readonly kind: "lowered"; readonly entry: ApplicationNfRefactorEntryV1 }
  | ApplicationRefactorTargetRefusalV1 {
  const statement = (path: string, index: number): Required<NfNodeHandleV1> => {
    const node = moduleStatements(basis.files.find((file) => file.path === path)!.nf)[index];
    if (node === undefined) throw new TypeError(`${path} has no statement ${index}`);
    return { kind: "node", path, id: node.id, occurrence: [index] };
  };
  const lowered = (target: Required<NfNodeHandleV1>, binding?: string) => ({
    kind: "lowered" as const,
    entry: Object.freeze({
      kind: "nf-refactor" as const,
      refactor: Object.freeze({
        ...operation,
        target,
        ...(binding === undefined ? {} : { binding }),
      }) as ApplicationNfRefactorEntryV1["refactor"],
    }),
  });
  const parts = parseApplicationNodeIdV1(operation.target);
  if (parts?.form === "decl") {
    const file = basis.files.find((row) => applicationModuleStemV1(row.path) === parts.stem);
    const index = file === undefined ? -1 : declaringStatement(file, parts.name);
    if (file === undefined || index < 0) {
      return {
        kind: "missing",
        target: operation.target,
        message:
          file === undefined
            ? `no module has the stem ${parts.stem}`
            : `${file.path} declares no ${parts.name}`,
      };
    }
    // A decl: node names one binding: a rename of a statement that declares several renames that one, unless binding names another.
    const several =
      operation.kind === "rename" &&
      operation.binding === undefined &&
      operation.parameter === undefined &&
      operation.prop === undefined &&
      !TypeAliasDecl.is(moduleStatements(file.nf)[index]!) &&
      !InterfaceDecl.is(moduleStatements(file.nf)[index]!) &&
      declarationLocalNames(moduleStatements(file.nf)[index]! as DeclNode).length > 1;
    return lowered(statement(file.path, index), several ? parts.name : undefined);
  }
  if (parts?.form === "collection") {
    const declaration = basis.collection(parts.name);
    if (declaration === undefined)
      return {
        kind: "missing",
        target: operation.target,
        message: `no collection is named ${parts.name}`,
      };
    if (declaration.name === undefined) {
      return {
        kind: "request-shape",
        field: "target",
        message: `${operation.target} is a bare collection(…) statement, which binds no name; bind it with a const first`,
      };
    }
    return lowered(statement(declaration.path, declaration.index));
  }
  if (operation.kind === "component.extract") {
    const element = resolveApplicationElementAddressV1(basis.roster, operation.target);
    return element.kind === "element" ? lowered(element.element) : { ...element, field: "target" };
  }
  const row = rosterRow(basis.roster, operation.target, "declaration", "locals");
  if ("message" in row) return { ...row, field: "target" };
  if (!isApplicationLocalRowV1(row)) {
    // A module-level declaration's node is its node id, which the result names a rename by.
    const handle = applicationRosterRowHandleV1(row);
    const stem = applicationModuleStemV1(handle.path);
    const ids =
      stem === undefined
        ? []
        : row.declarations.map((ref) =>
            formatApplicationNodeIdV1({ form: "decl", stem, name: ref.localName }),
          );
    return {
      kind: "request-shape",
      field: "target",
      message:
        `${operation.target} is a module-level declaration, which a refactor names by its node id` +
        (ids.length === 0 ? "" : ` (${ids.join(", ")})`),
      ...(ids.length === 0 ? {} : { expected: ids.join(" | ") }),
    };
  }
  return lowered(applicationRosterRowHandleV1(row));
}
