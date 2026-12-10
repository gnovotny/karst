import { canonicalBytewiseCompare } from "@karst/crypto";
import { isProjectSpecifier } from "@karst/nf-core";
import { Attr, Element } from "@karst/nf-core/nodes";
import { resolveSpecifier } from "@karst/nf-core";
import type { AuthoredDeclarationRef, AuthoredSiteRef } from "@karst/atlas";
import { walkAuthoredProject } from "./authored-project-inventory.js";
import { authoredRefKey } from "./authored-ref-key.js";
import type {
  AuthoredRef,
  ComponentDeclarationAuthoredRef,
  ModuleDeclarationAuthoredRef,
} from "./project-authoring-contracts.js";
import { retainedCurrentOwnerFactsV1, type ColdFactSnapshot } from "./project-revision-preparer.js";

export interface ProjectAdmissionObjectFactV1 {
  readonly key: string;
  readonly revision: string;
  /** Current-snapshot ref; policy comparison must roster-bind it through verified V2 correspondence. */
  readonly authoredSite?: Readonly<{
    readonly ref: AuthoredSiteRef;
    readonly siteKind: "element" | "binding";
    readonly event?: string;
  }>;
}
export type ProjectAdmissionObjectFactObserverV1 = (
  operation: "unit-index-read" | "authored-owner-projection" | "object-row",
  path: string,
) => void;

type DeclarationRef = ModuleDeclarationAuthoredRef | ComponentDeclarationAuthoredRef;
const declarationKey = (ref: AuthoredDeclarationRef) =>
  JSON.stringify(
    ref.scope === "module"
      ? [ref.modulePath, ref.localName]
      : [ref.modulePath, ref.componentName, ref.localName],
  );

/** Project authored-object identity over addressed owners, without printing or analyzing source. */
export function projectAdmissionObjectFactsV1(
  facts: ColdFactSnapshot,
  paths: readonly string[],
  observe: ProjectAdmissionObjectFactObserverV1 = () => {},
): readonly ProjectAdmissionObjectFactV1[] {
  const objects = new Map<string, ProjectAdmissionObjectFactV1>();
  const files: ColdFactSnapshot["derived"]["files"][number][] = [];
  const addressedOwners: NonNullable<ReturnType<typeof retainedCurrentOwnerFactsV1>>[] = [];
  const add = (
    ref: AuthoredRef,
    revision: string | undefined,
    path: string,
    authoredSite?: ProjectAdmissionObjectFactV1["authoredSite"],
  ) => {
    if (revision === undefined)
      throw new TypeError("authored policy object lacks its normalized identity");
    const key = authoredRefKey(ref);
    if (objects.has(key)) throw new TypeError("duplicate authored object in prepared policy facts");
    observe("object-row", path);
    objects.set(
      key,
      Object.freeze({ key, revision, ...(authoredSite === undefined ? {} : { authoredSite }) }),
    );
  };
  for (const path of new Set(paths)) {
    // semanticUnits is the retained sorted inventory. Addressing a leaf must not
    // enumerate or decode unrelated source units.
    let lower = 0;
    let upper = facts.semanticUnits.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      const row = facts.semanticUnits[middle]!;
      observe("unit-index-read", row.path);
      if (canonicalBytewiseCompare(row.path, path) < 0) lower = middle + 1;
      else upper = middle;
    }
    const unit = facts.semanticUnits[lower];
    if (unit === undefined || unit.path !== path) continue;
    if (unit.unitKind !== "module") {
      add({ kind: "file", path }, unit.contentId, path);
      continue;
    }
    observe("authored-owner-projection", path);
    const owner = retainedCurrentOwnerFactsV1(facts, path);
    if (owner === undefined || owner.file === null) {
      throw new TypeError("authored policy object lacks its retained module owner");
    }
    const file = owner.file;
    add({ kind: "file", path }, file.module.nf.id, path);
    files.push(file);
    addressedOwners.push(owner);
  }
  // Policy facts remain limited to addressed owners, but an addressed JSX
  // head can bind a declaration in an unchanged project module. Supply those
  // exact resolved targets as binding context without projecting their objects.
  const resolutionFiles = new Map(files.map((file) => [file.path, file]));
  const supply = (targetPath: string): void => {
    if (resolutionFiles.has(targetPath)) return;
    const target = retainedCurrentOwnerFactsV1(facts, targetPath)?.file;
    if (target !== null && target !== undefined) resolutionFiles.set(targetPath, target);
  };
  const moduleExists = {
    has: (path: string) => retainedCurrentOwnerFactsV1(facts, path)?.file != null,
  };
  for (const owner of addressedOwners) {
    for (const resolution of owner.resolutions) {
      if (resolution.status === "resolved" && resolution.targetPath !== null)
        supply(resolution.targetPath);
    }
    // Normalization routes an import through a re-exporting module to the
    // declaring module, so the normalized import names a module the authored
    // resolution (the re-exporter) does not.
    for (const binding of owner.file!.imports) {
      if (binding.specifier === undefined || !isProjectSpecifier(binding.specifier)) continue;
      const targetPath = resolveSpecifier(owner.path, binding.specifier, moduleExists);
      if (targetPath !== null) supply(targetPath);
    }
  }
  const walk = walkAuthoredProject({ files }, { files: [...resolutionFiles.values()] });
  const declarations = new Map<string, DeclarationRef>();
  for (const { declaration, node } of walk.declarationRows) {
    const { ref } = declaration;
    const authored: DeclarationRef =
      ref.scope === "module"
        ? {
            kind: "module-declaration",
            path: ref.modulePath,
            name: ref.localName,
            declarationKind: declaration.kind,
          }
        : {
            kind: "component-declaration",
            path: ref.modulePath,
            component: ref.componentName,
            name: ref.localName,
            declarationKind: declaration.kind,
          };
    declarations.set(declarationKey(ref), authored);
    add(authored, node.id, ref.modulePath);
  }
  for (const site of walk.elementSites) {
    const owner = declarations.get(declarationKey(site.ref.container));
    if (owner === undefined) throw new TypeError("authored policy site lacks its declared owner");
    const path = site.ref.container.modulePath;
    const canonicalRef = Object.freeze({
      container: Object.freeze({ kind: "declaration" as const, declaration: site.ref.container }),
      siteId: site.ref.siteId,
    });
    add(
      { kind: "site", owner, siteKind: "element", siteId: site.ref.siteId },
      site.node.id,
      path,
      Object.freeze({ ref: canonicalRef, siteKind: "element" as const }),
    );
    // A Fragment site has no attributes.
    for (const attribute of Element.is(site.node) ? Element.attrs(site.node) : []) {
      const event = Attr.is(attribute) ? Attr.name(attribute) : undefined;
      if (event === undefined || !/^on[A-Z]/.test(event)) continue;
      add(
        {
          kind: "site",
          owner,
          siteKind: "binding",
          siteId: JSON.stringify([site.ref.siteId, event]),
        },
        attribute.id,
        path,
        Object.freeze({ ref: canonicalRef, siteKind: "binding" as const, event }),
      );
    }
  }
  return Object.freeze(
    [...objects.values()].sort((left, right) => canonicalBytewiseCompare(left.key, right.key)),
  );
}
