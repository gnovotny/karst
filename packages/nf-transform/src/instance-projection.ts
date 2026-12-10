/** Catalog correspondence projection: metadata and member spelling do not describe code. */
import {
  collectScopeBindings,
  declarationLocalNames,
  declaredTypeParamNames,
  instanceRecordAtomsV1,
  makeNode,
  mapChildren,
  nodeAtPath,
  withInstanceMetadataV1,
  type InstanceRecordV1,
  type NormNode,
} from "@karst/nf-core";
import {
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  FuncDecl,
  Ident,
  InterfaceDecl,
  TypeAliasDecl,
  VarDecl,
} from "@karst/nf-core/nodes";
import { referenceSites, renamedReferenceAtoms } from "./nf-operations/scope";
import { issue, replaceAt, withChildren, type Plain } from "./nf-operations/tree";
import { isTrustedNfOperandV1, issueTrustedNfOperandV1 } from "./nf-operations/trusted";
import type { FilledTemplate } from "./template/fill";

export interface InstanceProjectionMemberV1 {
  readonly key: string;
  readonly use: number;
  readonly declaration: NormNode;
  /** Module-local names resolving to another member, including imported aliases. */
  readonly references?: ReadonlyMap<string, string>;
}

export function instanceMemberPlaceholderV1(key: string, use: number): string {
  return key === "root" && use === 0 ? "$root" : `$m:${key}:${use}`;
}

/** Rename only references to the declaration itself or unbound module names. */
export function instanceDeclarationProjectionV1(
  declaration: NormNode,
  ownName: string,
  references: ReadonlyMap<string, string> = new Map(),
): NormNode {
  const markerFree = withInstanceMetadataV1(declaration);
  const names = declarationLocalNames(markerFree as never);
  const original = TypeAliasDecl.is(markerFree)
    ? TypeAliasDecl.name(markerFree)
    : InterfaceDecl.is(markerFree)
      ? InterfaceDecl.name(markerFree)
      : names[0];
  const params = ComponentDecl.is(markerFree)
    ? ComponentDecl.params(markerFree)
    : FuncDecl.is(markerFree)
      ? FuncDecl.params(markerFree)
      : undefined;
  const parameterNames =
    params === undefined
      ? new Set<string>()
      : ComponentPropsParam.is(params)
        ? new Set([ComponentPropsParam.local(params)])
        : ComponentParams.is(params)
          ? new Set(
              Array.from({ length: ComponentParams.bindingCount(params) }, (_, i) =>
                ComponentParams.bindingLocal(params, i),
              ),
            )
          : collectScopeBindings(params as never);
  const typeParameterNames = new Set(declaredTypeParamNames(markerFree));
  let wrapper: Plain = { kind: "Module", atoms: [], children: [markerFree] };
  for (const site of referenceSites(wrapper, new Set())) {
    const own =
      original !== undefined &&
      site.name === original &&
      Array.isArray(site.binder) &&
      (site.binder.length === 0 ||
        (site.binder.length === 1 &&
          site.binder[0] === 0 &&
          !(site.namespace === "type" ? typeParameterNames : parameterNames).has(original)));
    const replacement = own
      ? ownName
      : site.binder === null
        ? references.get(site.name)
        : undefined;
    if (replacement === undefined) continue;
    const node = nodeAtPath(wrapper, site.path)!;
    const atoms = renamedReferenceAtoms(node, replacement);
    wrapper = replaceAt(wrapper, site.path, {
      ...withChildren(
        node,
        mapChildren(node, (child) => child),
      ),
      atoms,
    });
  }
  let root = nodeAtPath(wrapper, [0])!;
  if (original !== undefined) {
    if (VarDecl.is(root) && Ident.is(VarDecl.target(root))) {
      root = replaceAt(root, [VarDecl.slots.target], {
        kind: "Ident",
        atoms: [ownName],
        children: [],
      });
    } else
      root = {
        ...withChildren(
          root,
          mapChildren(root, (child) => child),
        ),
        atoms: [ownName, ...root.atoms.slice(1)],
      };
  }
  return issue(
    withChildren(
      root,
      mapChildren(root, (child) => child),
      {},
    ),
  );
}

/** Ordered member addresses and canonical projected content ids, independent of source layout. */
export function instanceCodeProjectionV1(
  members: readonly InstanceProjectionMemberV1[],
): readonly (readonly [string, number, string])[] {
  return Object.freeze(
    [...members]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.use - b.use))
      .map((member) =>
        Object.freeze([
          member.key,
          member.use,
          instanceDeclarationProjectionV1(
            member.declaration,
            instanceMemberPlaceholderV1(member.key, member.use),
            member.references,
          ).id,
        ] as const),
      ),
  );
}

/** Metadata attachment preserves an operand's existing authority; copies cannot gain trust. */
export function withFilledTemplateInstanceV1(
  fill: FilledTemplate,
  record: InstanceRecordV1,
): FilledTemplate {
  const declaration = withInstanceMetadataV1(
    fill.declaration,
    makeNode("Instance", instanceRecordAtomsV1(record), []),
  );
  const declarations = Object.freeze(
    fill.declarations.map((member) =>
      Object.freeze({
        ...member,
        declaration: withInstanceMetadataV1(
          member.declaration,
          makeNode("InstanceMember", [record.id, member.key, String(member.use)], []),
        ),
      }),
    ),
  );
  const nodes = [declaration, ...declarations.map((member) => member.declaration)];
  const operand = isTrustedNfOperandV1(fill.operand)
    ? issueTrustedNfOperandV1(nodes)
    : Object.freeze({ kind: "nf" as const, nodes: Object.freeze(nodes) });
  return Object.freeze({ ...fill, declaration, declarations, operand });
}
