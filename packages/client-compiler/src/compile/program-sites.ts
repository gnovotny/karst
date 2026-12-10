import { printModule } from "@karst/nf-transform";
import { childAt, moduleStatements, importTargetOf, type NormNode } from "@karst/nf-core";
import { Attr, Element, ImportDecl, NamespaceImportDecl, StrLit } from "@karst/nf-core/nodes";
import type {
  AuthoredElementHead,
  AuthoredSiteRef,
  AuthoredSiteRoster,
  PrintedOccurrenceSpan,
} from "@karst/atlas";

export const PROGRAM_SITE_PROP = "__karstProgramSite";

/** Import provenance, including named aliases and namespace members; a local lookalike is inert. */
function isProgramMountHeadV1(module: NormNode, head: AuthoredElementHead): boolean {
  if (head.kind !== "component" || head.binding.scope !== "module") return false;
  for (const node of moduleStatements(module)) {
    const target = importTargetOf(node);
    if (target?.kind !== "package" || target.target !== "karst/programs") continue;
    if (ImportDecl.is(node) && !ImportDecl.typeOnly(node)) {
      for (let i = 0; i < ImportDecl.bindingCount(node); i += 1) {
        if (
          ImportDecl.bindingLocal(node, i) === head.binding.localName &&
          ImportDecl.bindingImported(node, i) === "Program" &&
          ImportDecl.bindingMode(node, i) !== "type" &&
          (head.members?.length ?? 0) === 0
        )
          return true;
      }
    }
    if (
      NamespaceImportDecl.is(node) &&
      NamespaceImportDecl.mode(node) === "value" &&
      NamespaceImportDecl.local(node) === head.binding.localName &&
      head.members?.length === 1 &&
      head.members[0] === "Program"
    )
      return true;
  }
  return false;
}

export interface ProgramMountSiteV1 {
  readonly address: AuthoredSiteRef;
  readonly modulePath: string;
  readonly propsExpression: string | null;
  readonly literalName: string | null;
  readonly occurrencePath: readonly number[];
}

/** Build once for an accepted occurrence. Paths and content ids bind every row to its canonical NF. */
export function programMountSitesV1(
  files: readonly { readonly path: string; readonly nf: NormNode }[],
  roster: AuthoredSiteRoster,
): readonly ProgramMountSiteV1[] {
  const modules = new Map(files.map((file) => [file.path, file.nf]));
  const printed = new Map<
    string,
    { source: string; spans: ReadonlyMap<string, PrintedOccurrenceSpan> }
  >();
  const rows: ProgramMountSiteV1[] = [];
  for (const row of roster.rows) {
    if (row.kind !== "element") continue;
    const modulePath =
      row.ref.container.kind === "module"
        ? row.ref.container.modulePath
        : row.ref.container.declaration.modulePath;
    const module = modules.get(modulePath);
    if (module === undefined || !isProgramMountHeadV1(module, row.head)) continue;
    let node = module;
    for (const step of row.occurrencePath) {
      if (node.kind !== step.parentKind)
        throw new TypeError("Program mount roster path disagrees with source");
      node = childAt(node, step.index);
    }
    if (!Element.is(node) || node.id !== row.contentId)
      throw new TypeError("Program mount roster content disagrees with source");
    const path = row.occurrencePath.map((step) => step.index);
    let propsIndex: number | undefined;
    let literalName: string | null = null;
    for (let i = 0; i < Element.attrCount(node); i += 1) {
      const attr = Element.attr(node, i);
      if (attr.kind === "SpreadAttr") {
        literalName = null;
        propsIndex = undefined;
      } else if (Attr.is(attr)) {
        const value = Attr.value(attr);
        if (Attr.name(attr) === "name") literalName = StrLit.is(value) ? StrLit.value(value) : null;
        if (Attr.name(attr) === "props") propsIndex = i;
      }
    }
    let propsExpression: string | null = null;
    if (propsIndex !== undefined) {
      let output = printed.get(modulePath);
      if (output === undefined) {
        let spans: readonly PrintedOccurrenceSpan[] = [];
        const source = printModule(module, {
          specifiers: { modulePath, knownPaths: new Set(modules.keys()) },
          onOccurrenceSpans: (value) => {
            spans = value;
          },
        });
        output = { source, spans: new Map(spans.map((span) => [span.occurrencePath, span])) };
        printed.set(modulePath, output);
      }
      const valuePath = [
        "root",
        ...path,
        Element.slots.attrList,
        propsIndex,
        Attr.slots.value,
      ].join(".");
      const span = output.spans.get(valuePath);
      if (span === undefined)
        throw new TypeError("Program mount props expression has no canonical printed span");
      propsExpression = output.source.slice(span.startOffset, span.endOffset);
    }
    rows.push(
      Object.freeze({
        address: row.ref,
        modulePath,
        propsExpression,
        literalName,
        occurrencePath: Object.freeze(path),
      }),
    );
  }
  return Object.freeze(rows);
}
