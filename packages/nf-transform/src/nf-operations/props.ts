/**
 * A component's props as the refactor operations see them:
 * the props type whose members a prop rename, add or remove edits, the reads of each prop in
 * the component, and the component's uses across the project. `rename` with `prop` and the
 * component form of `parameter.add`/`remove` share these rules.
 */
import {
  declaredTypeParamNames,
  mapChildren,
  nodeAtPath,
  paramListBindingNames,
} from "@karst/nf-core";
import {
  Arrow,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Element,
  Attr,
  ChainMember,
  GetterSig,
  ImportDecl,
  Index,
  InterfaceDecl,
  MethodSig,
  ObjectType,
  OptionalChain,
  PropertySig,
  PropRead,
  SetterSig,
  SpreadAttr,
  StrLit,
  TypeAliasDecl,
  TypeAnn,
  TypeRef,
} from "@karst/nf-core/nodes";

import { canonicalClassAttributeName } from "../class-attribute-alias";
import type { NormFile } from "../project";
import { importLocalsOfRoot } from "./imports";
import { projectReferencesV1, type NfProjectFilesV1 } from "./project-references";
import type { NfApplicationReasonV1, NfRefusalSiteV1 } from "./refusal";
import { referenceSites } from "./scope";
import { isPrefix, samePath, statementsOf, type Path, type Plain } from "./tree";

/** Refuses KST_SOURCE_OPERATION_INAPPLICABLE with `reason`, as the calling operation names it. */
export type NfPropsFailV1 = (
  reason: NfApplicationReasonV1,
  detail: string,
  sites?: readonly NfRefusalSiteV1[],
) => never;

/** Names a component's props parameter cannot rename, add or remove: Solid gives them meaning. */
export const RESERVED_PROP_NAMES: ReadonlySet<string> = new Set(["children", "ref"]);

/**
 * A name a prop can take: an identifier name, so it spells a JSX attribute, a props-type member and
 * a `props.<name>` read alike. Reserved words are names (`default`, `class`, `for`); `aria-label`
 * or `on:click` would need a quoted member and an index read. `className` is not: normalization
 * reads that attribute as `class`, so the attribute and the member would name different props.
 */
export function isPropNameV1(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/u.test(name) && canonicalClassAttributeName(name) === name;
}

/**
 * A module-scope component and its props parameter. `params` is absent for a component without
 * one; `local` is the `ComponentPropsParam` local (`props`), absent for `ComponentParams`.
 */
export interface NfComponentV1 {
  /** The declaring module's basis file. */
  readonly file: NormFile;
  /** The `ComponentDecl` statement. */
  readonly statement: Path;
  readonly name: string;
  readonly params?: Path;
  readonly local?: string;
}

/**
 * The type whose members are the props: an inline object type of the parameter, or a same-module
 * type alias of an object type or an interface. `statement` holds the members: the component's
 * own for an inline type. `members` is the `ObjectType` or `InterfaceMembers` node.
 */
export interface NfPropsTypeV1 {
  readonly statement: Path;
  readonly members: Path;
  readonly inline: boolean;
}

/**
 * A read of one prop in the component:
 * - `prop-read`: a `PropRead` rooted at the prop (`props.title.length`, a destructured local).
 *   Inside a component the normalizer lowers every `props.<prop>` to one; a server function body,
 *   where it would not, refuses capturing `props` (KST_SERVER_FUNCTION_INVALID);
 * - `binding`: a `ComponentParams` binding of the prop, `index` its binding index;
 * - `local`: a read of a `ComponentParams` local as an `Ident`.
 */
interface NfPropReadV1 {
  readonly kind: "prop-read" | "binding" | "local";
  readonly prop: string;
  readonly occurrence: Path;
  readonly index?: number;
}

/**
 * A use of the `ComponentPropsParam` local as an `Ident`, which is never a written prop read: a
 * spread, an argument, a destructuring, `splitProps`, `props["x"]`, `props?.x`, a `typeof props`. `prop` names
 * the one prop the use reads when it is static (`props["x"]`, `props?.x`); undefined otherwise.
 */
export interface NfPropsWholeUseV1 {
  readonly occurrence: Path;
  readonly prop?: string;
}

export interface NfComponentPropReadsV1 {
  readonly reads: readonly NfPropReadV1[];
  readonly whole: readonly NfPropsWholeUseV1[];
}

/** A JSX use of the component: `<Card …>` through any import of it. */
export interface NfComponentJsxUseV1 {
  readonly path: string;
  /** The `Element`. */
  readonly occurrence: Path;
  /** The element has a spread attribute, which may pass any prop. */
  readonly spread: boolean;
}

export interface NfComponentUsesV1 {
  readonly jsx: readonly NfComponentJsxUseV1[];
  /**
   * Each site that uses the component other than as a JSX tag, an import, a re-export or a type,
   * and each unproven site: a `value` or `call` use, a destructured key of an awaited `import()`, a
   * dotted tag. `kind` is the site kind or the unproven reason.
   */
  readonly other: readonly NfRefusalSiteV1[];
}

/** The component a module statement declares, or a `target` refusal. */
export function componentAtV1(file: NormFile, statement: Path, fail: NfPropsFailV1): NfComponentV1 {
  const node = nodeAtPath(file.nf as Plain, statement);
  if (statement.length !== 1 || node === undefined || !ComponentDecl.is(node)) {
    return fail(
      "target",
      `the target is a ${node?.kind ?? "missing node"}, not a module-scope component`,
    );
  }
  const params = ComponentDecl.params(node);
  return {
    file,
    statement,
    name: ComponentDecl.name(node),
    ...(params === undefined ? {} : { params: [...statement, ComponentDecl.slots.params] }),
    ...(params !== undefined && ComponentPropsParam.is(params)
      ? { local: ComponentPropsParam.local(params) }
      : {}),
  };
}

/**
 * The component's props type: inline, or a same-module type alias of an object type or an
 * interface that extends nothing, takes no type parameters, and that nothing but the props
 * parameter uses. Anything else refuses KST_SOURCE_OPERATION_INAPPLICABLE `target`, with the other uses as sites. Undefined
 * for a component without a props parameter.
 */
export function propsTypeV1(
  project: NfProjectFilesV1,
  component: NfComponentV1,
  fail: NfPropsFailV1,
): NfPropsTypeV1 | undefined {
  if (component.params === undefined) return undefined;
  const root = component.file.nf as Plain;
  const params = nodeAtPath(root, component.params)!;
  const typeSlot = ComponentPropsParam.is(params)
    ? ComponentPropsParam.slots.type
    : ComponentParams.slots.type;
  // Under `const Name: Component<P> = (props) => …` the declarator carries the props type.
  if (!TypeAnn.is(nodeAtPath(root, [...component.params, typeSlot])!)) {
    return fail(
      "target",
      `the props type of ${component.name} is its declarator's type; annotate its props parameter to edit its props`,
    );
  }
  const annotation = [...component.params, typeSlot, TypeAnn.slots.type];
  const type = nodeAtPath(root, annotation)!;
  if (ObjectType.is(type))
    return { statement: component.statement, members: annotation, inline: true };
  const shape = `the props type of ${component.name} must be an object type, or a type alias or interface of this module`;
  if (!TypeRef.is(type) || TypeRef.segmentCount(type) !== 1 || TypeRef.argCount(type) !== 0)
    return fail("target", shape);
  const name = TypeRef.segment(type, 0);
  if (declaredTypeParamNames(nodeAtPath(root, component.statement) as never).includes(name)) {
    return fail("target", `${shape}; ${name} is a type parameter`);
  }
  const at = statementsOf(root).findIndex(
    (node) =>
      (TypeAliasDecl.is(node) && TypeAliasDecl.name(node) === name) ||
      (InterfaceDecl.is(node) && InterfaceDecl.name(node) === name),
  );
  if (at < 0) return fail("target", `${shape}; ${name} is imported or global`);
  const declaration = statementsOf(root)[at]!;
  let members: Path;
  if (TypeAliasDecl.is(declaration)) {
    if (
      TypeAliasDecl.typeParams(declaration) !== undefined ||
      !ObjectType.is(TypeAnn.type(TypeAliasDecl.type(declaration)))
    ) {
      return fail("target", `${shape}; the alias ${name} is not a plain object type`);
    }
    members = [at, TypeAliasDecl.slots.type, TypeAnn.slots.type];
  } else {
    if (
      statementsOf(root).some(
        (node, index) =>
          index !== at && InterfaceDecl.is(node) && InterfaceDecl.name(node) === name,
      )
    ) {
      return fail("target", `${shape}; the interface ${name} merges several declarations`);
    }
    if (
      InterfaceDecl.typeParams(declaration as never) !== undefined ||
      InterfaceDecl.heritageClauseCount(declaration as never) !== 0
    ) {
      return fail(
        "target",
        `${shape}; the interface ${name} extends a type or takes type parameters`,
      );
    }
    members = [at, InterfaceDecl.slots.members];
  }
  const references = projectReferencesV1({
    files: project.files,
    target: { path: component.file.path, scope: [], name, namespace: "type" },
  });
  const others: NfRefusalSiteV1[] = [
    ...references.sites
      .filter(
        (site) =>
          site.kind !== "declaration" &&
          !(site.path === component.file.path && samePath(site.occurrence, annotation)),
      )
      .map((site) => project.site(site.path, site.occurrence, site.kind)),
    ...references.unproven.map((site) => project.site(site.path, site.occurrence, site.reason)),
  ];
  if (others.length > 0) {
    fail(
      "target",
      `the props type ${name} of ${component.name} is used elsewhere, so its members are not only props: ` +
        others
          .slice(0, 3)
          .map((site) => `${site.path}:${site.line}`)
          .join(", "),
      others,
    );
  }
  return { statement: [at], members, inline: false };
}

/** The member paths of the props type named `name`: a property, a method, or a getter and setter. */
export function propMemberPathsV1(root: Plain, type: NfPropsTypeV1, name: string): readonly Path[] {
  const list = nodeAtPath(root, type.members)!;
  return mapChildren(list, (member, index) => {
    const named = PropertySig.is(member)
      ? PropertySig.name(member)
      : MethodSig.is(member)
        ? MethodSig.name(member)
        : GetterSig.is(member)
          ? GetterSig.name(member)
          : SetterSig.is(member)
            ? SetterSig.name(member)
            : undefined;
    return named === name ? [[...type.members, index]] : [];
  }).flat();
}

/**
 * Every read of a prop in the component, and every use of its `ComponentPropsParam` local as a
 * whole. A `PropRead` rooted at a `<For>` binder reads the binder, not a prop, and a nested
 * function's own `props` parameter shadows the component's: neither is listed.
 */
export function componentPropReadsV1(component: NfComponentV1): NfComponentPropReadsV1 {
  const root = component.file.nf as Plain;
  const reads: NfPropReadV1[] = [];
  const whole: NfPropsWholeUseV1[] = [];
  if (component.params === undefined) return { reads, whole };
  const params = nodeAtPath(root, component.params)!;
  const propOfLocal = new Map<string, { prop: string; index: number }>();
  if (ComponentParams.is(params)) {
    for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
      const prop = ComponentParams.bindingProp(params, index);
      propOfLocal.set(ComponentParams.bindingLocal(params, index), { prop, index });
      reads.push({ kind: "binding", prop, occurrence: component.params, index });
    }
  }
  for (const site of referenceSites(root, importLocalsOfRoot(root), true)) {
    if (
      !isPrefix(component.statement, site.path) ||
      !Array.isArray(site.binder) ||
      !samePath(site.binder, component.statement)
    )
      continue;
    const node = nodeAtPath(root, site.path)!;
    if (site.prop === true && PropRead.is(node)) {
      reads.push({ kind: "prop-read", prop: PropRead.root(node), occurrence: site.path });
      continue;
    }
    const local = propOfLocal.get(site.name);
    if (local !== undefined) {
      reads.push({ kind: "local", prop: local.prop, occurrence: site.path });
      continue;
    }
    if (site.name !== component.local) continue;
    whole.push({
      occurrence: site.path,
      ...staticProp(nodeAtPath(root, site.path.slice(0, -1))!, site.path.at(-1), site.inType),
    });
  }
  return { reads, whole };
}

/** The prop `props["x"]` or `props?.x` reads, when the local at child `slot` of `parent` is its object. */
function staticProp(parent: Plain, slot: number | undefined, inType: boolean): { prop?: string } {
  if (inType) return {};
  if (Index.is(parent) && slot === Index.slots.object) {
    const key = Index.index(parent) as Plain;
    return StrLit.is(key) ? { prop: StrLit.value(key) } : {};
  }
  if (
    OptionalChain.is(parent) &&
    slot === OptionalChain.slots.base &&
    OptionalChain.segmentCount(parent) > 0
  ) {
    const first = OptionalChain.segment(parent, 0) as Plain;
    return ChainMember.is(first) ? { prop: ChainMember.name(first) } : {};
  }
  return {};
}

/** The attribute indexes of the JSX use `element` that pass prop `name`. */
export function propAttributesV1(element: Plain, name: string): readonly number[] {
  return Element.attrs(element as never).flatMap((attr, at) =>
    Attr.is(attr as Plain) && Attr.name(attr as never) === name ? [at] : [],
  );
}

/** The binder names of each `<For>` template callback around `path`, outermost first. */
export function enclosingTemplateBindersV1(root: Plain, path: Path): readonly string[] {
  const names: string[] = [];
  for (let depth = 0; depth + 1 < path.length; depth += 1) {
    const node = nodeAtPath(root, path.slice(0, depth))!;
    if (!Element.is(node) || Element.tag(node) !== "For") continue;
    const child = nodeAtPath(root, path.slice(0, depth + 1));
    if (child !== undefined && Arrow.is(child))
      names.push(...paramListBindingNames(Arrow.params(child) as never));
  }
  return names;
}

/**
 * The component's uses across `files`: each JSX use, through an aliased or default import or not,
 * and each use or unproven site that no prop edit can follow (`other`). Imports, re-exports and
 * type uses are neither: a type use's consequences are the gate's type check's.
 */
export function componentUsesV1(
  project: NfProjectFilesV1,
  component: NfComponentV1,
): NfComponentUsesV1 {
  const references = projectReferencesV1({
    files: project.files,
    target: { path: component.file.path, scope: [], name: component.name, namespace: "value" },
  });
  const other = references.unproven.map((unproven) =>
    project.site(unproven.path, unproven.occurrence, unproven.reason),
  );
  const jsx: NfComponentJsxUseV1[] = [];
  for (const use of references.sites) {
    const root = project.at.get(use.path)!.nf as Plain;
    const node = nodeAtPath(root, use.occurrence)!;
    switch (use.kind) {
      case "declaration":
      case "re-export":
      case "type":
        continue;
      // A destructured key of an awaited `import()` binds a local whose uses the analysis does not follow.
      case "import":
        if (ImportDecl.is(node)) continue;
        break;
      case "jsx":
        // A dotted tag (`<Card.Item>`) reads a member of the component, not its props.
        if (Element.is(node) && !Element.tag(node).includes(".")) {
          jsx.push({
            path: use.path,
            occurrence: use.occurrence,
            spread: Element.attrs(node).some((attr) => SpreadAttr.is(attr)),
          });
          continue;
        }
        break;
      default:
        break;
    }
    other.push(project.site(use.path, use.occurrence, use.kind));
  }
  return { jsx, other };
}
