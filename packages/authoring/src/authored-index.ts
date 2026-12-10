import type { ProjectSourceContentId } from "@karst/atlas";
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  declStatementBodyNode,
  declarationLocalNames,
  type AuthoredDeclarationKind,
  type NormNode,
  moduleStatements,
} from "@karst/nf-core";
import { Attr, Block, Element } from "@karst/nf-core/nodes";

import { walkAuthoredProject } from "./authored-project-inventory";
import type { GateDiagnostic } from "./diagnostics";
import type { DerivedModule } from "./module";
import type { DerivedProject } from "./project-derive";
import type {
  AuthoredRef,
  ComponentDeclarationAuthoredRef,
  ModuleDeclarationAuthoredRef,
  SiteAuthoredRef,
} from "./project-authoring-contracts";
import type { ProjectSnapshotV3 } from "./project-revision-values.js";
import { authoredRefKey } from "./authored-ref-key";

export { authoredRefKey };

export type AuthoredObjectFamily = AuthoredDeclarationKind | "project" | "file" | "element";

/** One accepted global CSS file, indexed as a file subject. */
export interface AcceptedGlobalCssFileV1 {
  readonly path: string;
  readonly contentId: ProjectSourceContentId;
}

export interface AuthoredIndexEntry {
  readonly ref: AuthoredRef;
  readonly family: AuthoredObjectFamily;
  readonly parent?: AuthoredRef;
  readonly owner?: ModuleDeclarationAuthoredRef | ComponentDeclarationAuthoredRef;
  readonly objectRevision: string;
}

export interface AuthoredIndex {
  readonly snapshot: ProjectSnapshotV3;
  list(): readonly AuthoredIndexEntry[];
  /** Canonical project-wide subjects from which impact providers derive facts. */
  impactSeeds(): readonly AuthoredIndexEntry[];
  resolve(ref: AuthoredRef): AuthoredIndexEntry | undefined;
}

type AuthoredIndexProject = Pick<DerivedProject, "files">;

function copyRef(ref: AuthoredRef): AuthoredRef {
  switch (ref.kind) {
    case "project":
      return Object.freeze({ kind: "project" });
    case "file":
      return Object.freeze({ kind: "file", path: ref.path });
    case "module-declaration":
      return Object.freeze({
        kind: "module-declaration",
        path: ref.path,
        declarationKind: ref.declarationKind,
        name: ref.name,
      });
    case "component-declaration":
      return Object.freeze({
        kind: "component-declaration",
        path: ref.path,
        component: ref.component,
        declarationKind: ref.declarationKind,
        name: ref.name,
      });
    case "site":
      return Object.freeze({
        kind: "site",
        owner: copyRef(ref.owner) as SiteAuthoredRef["owner"],
        siteKind: ref.siteKind,
        siteId: ref.siteId,
      });
  }
}

function internalDiagnostic(reason: string): GateDiagnostic {
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message: `authored index projection invariant failed: ${reason}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    }),
  });
}

function moduleRef(
  path: string,
  declarationKind: AuthoredDeclarationKind,
  name: string,
): ModuleDeclarationAuthoredRef {
  return Object.freeze({ kind: "module-declaration", path, declarationKind, name });
}

function componentRef(
  path: string,
  component: string,
  declarationKind: AuthoredDeclarationKind,
  name: string,
): ComponentDeclarationAuthoredRef {
  return Object.freeze({
    kind: "component-declaration",
    path,
    component,
    declarationKind,
    name,
  });
}

function siteRef(
  owner: SiteAuthoredRef["owner"],
  siteKind: SiteAuthoredRef["siteKind"],
  siteId: string,
): SiteAuthoredRef {
  return Object.freeze({ kind: "site", owner, siteKind, siteId });
}

function entry(
  ref: AuthoredRef,
  family: AuthoredObjectFamily,
  objectRevision: string,
  parent?: AuthoredRef,
  owner?: ModuleDeclarationAuthoredRef | ComponentDeclarationAuthoredRef,
): AuthoredIndexEntry {
  return Object.freeze({
    ref: copyRef(ref),
    family,
    ...(parent === undefined ? {} : { parent: copyRef(parent) }),
    ...(owner === undefined ? {} : { owner: copyRef(owner) as typeof owner }),
    objectRevision,
  });
}

function topLevelDeclarations(module: DerivedModule): ReadonlyMap<string, NormNode> {
  const declarations = new Map<string, NormNode>();
  for (const node of moduleStatements(module.nf)) {
    for (const name of declarationLocalNames(node)) declarations.set(name, node);
  }
  return declarations;
}

function componentBodyDeclaration(
  module: DerivedModule,
  component: string,
  name: string,
): NormNode | undefined {
  const declaration = module.componentNodes.get(component)?.nf;
  if (declaration === undefined) return undefined;
  // Every statement-bodied declaration's body is a `Block`.
  const body = declStatementBodyNode(declaration);
  return body !== undefined && Block.is(body)
    ? Block.statements(body).find((node) => declarationLocalNames(node).includes(name))
    : undefined;
}

export function buildAuthoredIndex(
  project: AuthoredIndexProject,
  snapshot: ProjectSnapshotV3,
  acceptedGlobalCss: readonly AcceptedGlobalCssFileV1[] = [],
): AuthoredIndex {
  const walk = walkAuthoredProject(project);
  const inventory = walk.inventory;
  const modules = new Map(project.files.map((file) => [file.path, file.module]));
  const topLevels = new Map(
    project.files.map((file) => [file.path, topLevelDeclarations(file.module)]),
  );
  const entries = new Map<string, AuthoredIndexEntry>();

  const add = (value: AuthoredIndexEntry): void => {
    const key = authoredRefKey(value.ref);
    if (entries.has(key)) {
      throw Object.assign(
        new Error("authored index duplicate reference"),
        internalDiagnostic(`duplicate reference ${key}`),
      );
    }
    entries.set(key, value);
  };

  const projectEntry = entry({ kind: "project" }, "project", snapshot.head.projectId);
  add(projectEntry);

  for (const file of project.files) {
    add(entry({ kind: "file", path: file.path }, "file", file.module.nf.id, projectEntry.ref));
  }

  for (const file of acceptedGlobalCss) {
    add(entry({ kind: "file", path: file.path }, "file", file.contentId, projectEntry.ref));
  }

  for (const row of inventory.declarations) {
    const module = modules.get(row.ref.modulePath);
    const node =
      row.ref.scope === "module"
        ? topLevels.get(row.ref.modulePath)?.get(row.ref.localName)
        : module === undefined
          ? undefined
          : componentBodyDeclaration(module, row.ref.componentName, row.ref.localName);
    const ref =
      row.ref.scope === "module"
        ? moduleRef(row.ref.modulePath, row.kind, row.ref.localName)
        : componentRef(row.ref.modulePath, row.ref.componentName, row.kind, row.ref.localName);
    const owner =
      row.ref.scope === "component"
        ? moduleRef(row.ref.modulePath, "component", row.ref.componentName)
        : undefined;
    if (row.internalReason !== undefined) {
      add(
        entry(
          ref,
          row.kind,
          node?.id ?? row.runtimeIdentity,
          owner ?? { kind: "file", path: row.ref.modulePath },
          owner,
        ),
      );
      continue;
    }
    if (node === undefined) {
      add(entry(ref, row.kind, row.runtimeIdentity, owner, owner));
      continue;
    }
    add(
      row.ref.scope === "component"
        ? entry(ref, row.kind, node.id, owner, owner)
        : entry(ref, row.kind, node.id, { kind: "file", path: row.ref.modulePath }),
    );
  }

  const elementsByPathAndId = new Map<
    string,
    { readonly owner: SiteAuthoredRef["owner"]; readonly node: NormNode }
  >();
  for (const site of walk.elementSites) {
    const container = site.ref.container;
    const owner =
      container.scope === "module"
        ? [...entries.values()].find(
            (candidate) =>
              candidate.ref.kind === "module-declaration" &&
              candidate.ref.path === container.modulePath &&
              candidate.ref.name === container.localName,
          )?.ref
        : [...entries.values()].find(
            (candidate) =>
              candidate.ref.kind === "component-declaration" &&
              candidate.ref.path === container.modulePath &&
              candidate.ref.component === container.componentName &&
              candidate.ref.name === container.localName,
          )?.ref;
    if (owner?.kind !== "module-declaration" && owner?.kind !== "component-declaration") continue;
    elementsByPathAndId.set(JSON.stringify([container.modulePath, site.ref.siteId]), {
      owner,
      node: site.node as NormNode,
    });
  }

  for (const [encoded, element] of elementsByPathAndId) {
    const [, elementId] = JSON.parse(encoded) as [string, string];
    const ref = siteRef(element.owner, "element", elementId);
    add(entry(ref, "element", element.node.id, element.owner, element.owner));
  }

  for (const [encoded, element] of elementsByPathAndId) {
    const [, elementId] = JSON.parse(encoded) as [string, string];
    const attributes = Element.is(element.node) ? Element.attrs(element.node) : [];
    for (const attribute of attributes) {
      const event = Attr.is(attribute) ? Attr.name(attribute) : undefined;
      if (event === undefined || !/^on[A-Z]/.test(event)) continue;
      const ref = siteRef(element.owner, "binding", JSON.stringify([elementId, event]));
      add(entry(ref, "bind", attribute.id, element.owner, element.owner));
    }
  }

  const listed = Object.freeze(
    [...entries.values()].sort((left, right) =>
      canonicalBytewiseCompare(authoredRefKey(left.ref), authoredRefKey(right.ref)),
    ),
  );

  return Object.freeze({
    snapshot,
    list: () => listed,
    impactSeeds: () => listed,
    resolve: (ref: AuthoredRef) => entries.get(authoredRefKey(ref)),
  });
}
