import * as ts from "@typescript/typescript6";
import type { CatalogSidecar } from "./catalog-sidecars.mts";
import { keepFocusedComponentProp, publicValueExportsOf } from "./gen-solid-catalog-roster.mts";

const ROW_RECORD = "Readonly<Record<string, unknown>>";
const ROW_ACCESSOR = `() => readonly ${ROW_RECORD}[] | undefined`;
const OMITTED_PROPS = new Set(["class", "ref", "as"]);
const CONTAINER_TAGS = new Set([
  "div",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "aside",
  "nav",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

export type ElementExclusionReason =
  | "primitive-not-layout"
  | "ambiguous-row-type"
  | "record-source-deferred"
  | "required-action-callback"
  | "required-render-function-jsx"
  | "required-row-expression-deferred"
  | "required-unsupported-type"
  | "undocumented-prop"
  | "no-derived-family-parts"
  | "family-part-without-parent";
type PropReason =
  | "template-only"
  | "styling"
  | "action-callback"
  | "render-function-jsx"
  | "row-expression-deferred"
  | "unsupported-type"
  | "undocumented-prop";

export interface ElementSlot {
  readonly prop: string;
  readonly id: string;
  readonly type: string;
  readonly kind: "literal" | "scope-binding" | "field-path" | "child-template" | "child-list";
  readonly required: boolean;
  readonly doc: string;
  readonly of?: "rows";
  readonly from?: "row-keys";
  readonly templates?: readonly string[];
  readonly callbackArity?: number;
}

export type ElementDerivation =
  | {
      readonly exportName: string;
      readonly status: "derived";
      readonly templateName: string;
      readonly source: string;
      readonly slots: readonly ElementSlot[];
      readonly omitted: readonly { readonly prop: string; readonly reason: PropReason }[];
    }
  | {
      readonly exportName: string;
      readonly status: "excluded";
      readonly reason: ElementExclusionReason;
      readonly prop?: string;
    };

type Shape = {
  readonly type: string;
  readonly keyed: boolean;
  readonly omitted: readonly string[];
};
type Mapped =
  | {
      readonly type: string;
      readonly kind: ElementSlot["kind"];
      readonly of?: "rows";
      readonly from?: "row-keys";
      readonly omitted?: readonly string[];
      readonly callbackArity?: number;
    }
  | { readonly reason: PropReason };

/*
 * The checker orders union members by type id and mapped-type properties by their key union, both
 * of which follow the order in which it first created each type. A derivation that reads them must
 * order them itself, or the same program derives differently under a checker queried in another
 * order (the watch worker's warm program and a cold generator run query theirs in different
 * orders). Union members are ordered
 * by their text; properties by where they are declared, which keeps the authored order.
 */
function byText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function declaredAt(symbol: ts.Symbol): { readonly file: string; readonly pos: number } {
  let first = { file: "", pos: -1 };
  for (const declaration of symbol.declarations ?? []) {
    const file = declaration.getSourceFile().fileName;
    if (
      first.pos === -1 ||
      file < first.file ||
      (file === first.file && declaration.pos < first.pos)
    )
      first = { file, pos: declaration.pos };
  }
  return first;
}

function byDeclaration(left: ts.Symbol, right: ts.Symbol): number {
  const a = declaredAt(left);
  const b = declaredAt(right);
  return byText(a.file, b.file) || a.pos - b.pos || byText(left.getName(), right.getName());
}

function present(type: ts.Type): readonly ts.Type[] {
  return type.isUnion()
    ? type.types.filter((part) => (part.flags & ts.TypeFlags.Undefined) === 0)
    : [type];
}

function isJSX(type: ts.Type): boolean {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (symbol?.getName() !== "Element") return false;
  return (symbol.declarations ?? []).some((declaration) => {
    let parent = declaration.parent;
    while (parent !== undefined) {
      if (ts.isModuleDeclaration(parent) && parent.name.getText() === "JSX") return true;
      parent = parent.parent;
    }
    return false;
  });
}

function arrayItem(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  if (!checker.isArrayType(type)) return undefined;
  return checker.getTypeArguments(type as ts.TypeReference)[0];
}

function rowKey(type: ts.Type, row: ts.Type | undefined): boolean {
  if (row === undefined) return false;
  if ((type.flags & ts.TypeFlags.Index) !== 0) return (type as ts.IndexType).type === row;
  return (
    type.isIntersection() &&
    type.types.some((part) => rowKey(part, row)) &&
    type.types.every((part) => rowKey(part, row) || (part.flags & ts.TypeFlags.String) !== 0)
  );
}

function literalType(checker: ts.TypeChecker, type: ts.Type): string | undefined {
  if ((type.flags & ts.TypeFlags.StringLiteral) !== 0)
    return JSON.stringify((type as ts.StringLiteralType).value);
  if ((type.flags & ts.TypeFlags.NumberLiteral) !== 0)
    return String((type as ts.NumberLiteralType).value);
  if ((type.flags & ts.TypeFlags.String) !== 0) return "string";
  if ((type.flags & ts.TypeFlags.Number) !== 0) return "number";
  if ((type.flags & ts.TypeFlags.BooleanLike) !== 0)
    return (type.flags & ts.TypeFlags.BooleanLiteral) === 0
      ? "boolean"
      : checker.typeToString(type);
  if ((type.flags & ts.TypeFlags.Null) !== 0) return "null";
  return undefined;
}

/** One reason for every non-undefined member, or unsupported when the members disagree. */
function memberReason(
  checker: ts.TypeChecker,
  type: ts.Type,
  row: ts.Type | undefined,
): PropReason {
  const parts = present(type);
  if (parts.length === 0) return functionReason(checker, type, row);
  const reasons = new Set(parts.map((part) => functionReason(checker, part, row)));
  return reasons.size === 1 ? [...reasons][0]! : "unsupported-type";
}

function functionReason(
  checker: ts.TypeChecker,
  type: ts.Type,
  row: ts.Type | undefined,
): PropReason {
  const signature = type.getCallSignatures()[0];
  if (signature === undefined) return "unsupported-type";
  const result = checker.getReturnTypeOfSignature(signature);
  if (result.getSymbol()?.getName() === "Promise" || result.aliasSymbol?.getName() === "Promise")
    return "action-callback";
  if (isJSX(result)) return "render-function-jsx";
  if (
    row !== undefined &&
    signature
      .getParameters()
      .some(
        (parameter) =>
          checker.getTypeOfSymbolAtLocation(
            parameter,
            parameter.valueDeclaration ?? signature.declaration!,
          ) === row,
      )
  )
    return "row-expression-deferred";
  return "unsupported-type";
}

/** Render only the accepted literal subset, dropping optional nested callbacks such as column.cell. */
function literalShape(
  checker: ts.TypeChecker,
  type: ts.Type,
  row: ts.Type | undefined,
  path: string,
  seen = new Set<ts.Type>(),
): Shape | undefined {
  if (rowKey(type, row)) return { type: "string", keyed: true, omitted: [] };
  const parts = present(type);
  if (parts.length > 1) {
    const shapes = parts.map((part) => literalShape(checker, part, row, path, seen));
    if (shapes.some((shape) => shape === undefined)) return undefined;
    const ordered = (shapes as Shape[])
      .map((shape) => ({ shape, key: `${shape.type}\n${shape.omitted.join("\n")}` }))
      .sort((left, right) => byText(left.key, right.key))
      .map((row) => row.shape);
    return {
      type: [...new Set(ordered.map((shape) => shape.type))].join(" | "),
      keyed: ordered.some((shape) => shape.keyed),
      omitted: ordered.flatMap((shape) => shape.omitted),
    };
  }
  if (parts.length === 0) return undefined;
  const value = parts[0]!;
  const literal = literalType(checker, value);
  if (literal !== undefined) return { type: literal, keyed: false, omitted: [] };
  if (
    seen.has(value) ||
    value === row ||
    value.getCallSignatures().length > 0 ||
    (value.flags & ts.TypeFlags.Object) === 0
  )
    return undefined;
  const next = new Set([...seen, value]);
  const item = arrayItem(checker, value);
  if (item !== undefined) {
    const shape = literalShape(checker, item, row, `${path}[]`, next);
    return shape === undefined ? undefined : { ...shape, type: `readonly (${shape.type})[]` };
  }
  if (value.getNumberIndexType() !== undefined || value.getStringIndexType() !== undefined)
    return undefined;
  const members = [...value.getProperties()].sort(byDeclaration);
  if (members.length === 0) return undefined;
  const fields: string[] = [];
  const omitted: string[] = [];
  let keyed = false;
  for (const member of members) {
    const declaration = member.valueDeclaration ?? member.declarations?.[0];
    if (declaration === undefined) return undefined;
    const optional = (member.flags & ts.SymbolFlags.Optional) !== 0;
    const memberType = checker.getTypeOfSymbolAtLocation(member, declaration);
    const shape = literalShape(checker, memberType, row, `${path}.${member.getName()}`, next);
    if (shape === undefined) {
      if (!optional) return undefined;
      omitted.push(`${path}.${member.getName()} (${memberReason(checker, memberType, row)})`);
      continue;
    }
    keyed ||= shape.keyed;
    omitted.push(...shape.omitted);
    fields.push(
      `readonly ${JSON.stringify(member.getName())}${optional ? "?" : ""}: ${shape.type}`,
    );
  }
  return fields.length === 0 ? undefined : { type: `{ ${fields.join("; ")} }`, keyed, omitted };
}

function callbackType(
  checker: ts.TypeChecker,
  type: ts.Type,
  row: ts.Type | undefined,
): string | undefined {
  const signature = type.getCallSignatures()[0];
  if (
    signature === undefined ||
    (checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Void) === 0
  )
    return undefined;
  const parameters: string[] = [];
  for (const parameter of signature.getParameters()) {
    const declaration = parameter.valueDeclaration ?? parameter.declarations?.[0];
    if (
      declaration === undefined ||
      (ts.isParameter(declaration) && declaration.dotDotDotToken !== undefined)
    )
      return undefined;
    const value = checker.getTypeOfSymbolAtLocation(parameter, declaration);
    const item = arrayItem(checker, value);
    const text =
      value === row
        ? ROW_RECORD
        : item === row
          ? `${ROW_RECORD}[]`
          : literalShape(checker, value, undefined, parameter.getName())?.type;
    if (text === undefined) return undefined;
    parameters.push(
      `${parameter.getName()}${(parameter.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : ""}: ${text}`,
    );
  }
  return `(${parameters.join(", ")}) => void`;
}

function mapProp(
  checker: ts.TypeChecker,
  type: ts.Type,
  row: ts.Type | undefined,
  name: string,
  optional: boolean,
  binding: boolean,
  familyParts: readonly string[],
): Mapped {
  const values = present(type);
  if (isJSX(type) || (values.length === 1 && isJSX(values[0]!)))
    return {
      type: name === "children" && familyParts.length > 0 ? "JSX.Element[]" : "JSX.Element",
      kind: name === "children" && familyParts.length > 0 ? "child-list" : "child-template",
    };
  if (values.length === 1 && values[0]!.getCallSignatures().length > 0) {
    const callback = optional ? callbackType(checker, values[0]!, row) : undefined;
    if (callback !== undefined)
      return {
        type: callback,
        kind: "scope-binding",
        callbackArity: values[0]!.getCallSignatures()[0]!.getParameters().length,
      };
    return { reason: functionReason(checker, values[0]!, row) };
  }
  const shape = literalShape(checker, type, row, name);
  if (shape === undefined) return { reason: "unsupported-type" };
  if (binding)
    return shape.keyed
      ? { reason: "unsupported-type" }
      : { type: shape.type, kind: "scope-binding", omitted: shape.omitted };
  if (values.length === 1 && rowKey(values[0]!, row))
    return { type: "string", kind: "field-path", of: "rows" };
  return {
    type: shape.type,
    kind: "literal",
    ...(shape.keyed ? { of: "rows" as const, from: "row-keys" as const } : {}),
    omitted: shape.omitted,
  };
}

function hole(slot: ElementSlot): string {
  const spec = [
    `kind: ${JSON.stringify(slot.kind)}`,
    ...(slot.of === undefined ? [] : [`of: ${JSON.stringify(slot.of)}`]),
    ...(slot.from === undefined ? [] : [`from: ${JSON.stringify(slot.from)}`]),
    ...(slot.templates === undefined ? [] : [`templates: ${JSON.stringify(slot.templates)}`]),
    ...(slot.required ? [] : ["required: false"]),
    `doc: ${JSON.stringify(slot.doc)}`,
  ];
  return `hole<${slot.type}>(${JSON.stringify(slot.id)}, { ${spec.join(", ")} })`;
}

/** Pure checker-to-source derivation. No program construction, preparation or output writes. */
export function deriveElementTemplate(input: {
  readonly checker: ts.TypeChecker;
  readonly exportName: string;
  readonly symbol: ts.Symbol;
  readonly layer: "composite" | "layout" | "primitive";
  readonly description: string;
  readonly childTemplates?: readonly string[];
}): ElementDerivation {
  const { checker, exportName } = input;
  const exclude = (reason: ElementExclusionReason, prop?: string): ElementDerivation => ({
    exportName,
    status: "excluded",
    reason,
    ...(prop === undefined ? {} : { prop }),
  });
  if (input.layer === "primitive") return exclude("primitive-not-layout");
  if (input.childTemplates?.length === 0) return exclude("no-derived-family-parts", "children");
  const symbol =
    (input.symbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(input.symbol)
      : input.symbol;
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (declaration === undefined) return exclude("required-unsupported-type");
  const signature = checker.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures()[0];
  const parameter = signature?.getParameters()[0];
  if (signature === undefined || parameter === undefined)
    return exclude("required-unsupported-type");
  const generics = signature.typeParameters ?? [];
  if (
    generics.length > 1 ||
    (generics.length === 1 &&
      (checker.getBaseConstraintOfType(generics[0]!)?.flags ?? 0) !== ts.TypeFlags.NonPrimitive)
  )
    return exclude("ambiguous-row-type");
  const row = generics[0];
  const propsType = checker.getTypeOfSymbolAtLocation(
    parameter,
    parameter.valueDeclaration ?? declaration,
  );
  const props = checker
    .getApparentType(propsType)
    .getProperties()
    .filter((prop) => prop.getName() === "children" || keepFocusedComponentProp(checker, prop))
    .sort(byDeclaration);
  const rowProps =
    row === undefined
      ? []
      : props.filter((prop) => {
          const value = checker.getTypeOfSymbolAtLocation(
            prop,
            prop.valueDeclaration ?? declaration,
          );
          const parts = present(value);
          return (
            parts.length === 1 &&
            parts[0]!.getSymbol()?.getName() === "ReadonlyArray" &&
            arrayItem(checker, parts[0]!) === row
          );
        });
  if (row !== undefined && rowProps.length !== 1) {
    const record = props.find((prop) =>
      present(
        checker.getTypeOfSymbolAtLocation(prop, prop.valueDeclaration ?? declaration),
      ).includes(row),
    );
    return record === undefined
      ? exclude("ambiguous-row-type")
      : exclude("record-source-deferred", record.getName());
  }
  if (
    rowProps.length === 1 &&
    rowProps[0]!.getName() !== "rows" &&
    props.some((prop) => prop.getName() === "rows")
  )
    return exclude("ambiguous-row-type", "rows");
  const omitted: { prop: string; reason: PropReason }[] = [];
  const slots: ElementSlot[] = [];
  const nestedOmissions: string[] = [];
  for (const prop of props) {
    const name = prop.getName();
    if (OMITTED_PROPS.has(name)) {
      omitted.push({ prop: name, reason: "styling" });
      continue;
    }
    const tags = prop.getJsDocTags(checker);
    if (tags.some((tag) => tag.name === "templateOnly")) {
      omitted.push({ prop: name, reason: "template-only" });
      continue;
    }
    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    const type = checker.getTypeOfSymbolAtLocation(prop, prop.valueDeclaration ?? declaration);
    const doc = ts.displayPartsToString(prop.getDocumentationComment(checker)).trim();
    const binding = tags.some((tag) => tag.name === "binding");
    const mapped: Mapped =
      prop === rowProps[0]
        ? { type: ROW_ACCESSOR, kind: "scope-binding" }
        : mapProp(checker, type, row, name, optional, binding, input.childTemplates ?? []);
    const reason =
      "reason" in mapped ? mapped.reason : doc === "" ? "undocumented-prop" : undefined;
    if (reason !== undefined) {
      if (optional && !(input.layer === "layout" && name === "children")) {
        omitted.push({ prop: name, reason });
        continue;
      }
      return exclude(
        reason === "undocumented-prop" ? reason : (`required-${reason}` as ElementExclusionReason),
        name,
      );
    }
    if ("reason" in mapped) throw new Error("unreachable unmapped prop");
    nestedOmissions.push(...(mapped.omitted ?? []));
    slots.push({
      prop: name,
      id: prop === rowProps[0] ? "rows" : name,
      type: mapped.type,
      kind: mapped.kind,
      required: !optional,
      doc,
      ...(mapped.of === undefined ? {} : { of: mapped.of }),
      ...(mapped.from === undefined ? {} : { from: mapped.from }),
      ...(mapped.kind === "child-list" ? { templates: input.childTemplates } : {}),
      ...(mapped.callbackArity === undefined ? {} : { callbackArity: mapped.callbackArity }),
    });
  }
  const templateName = `${exportName}Element`;
  const attributes = slots
    .filter((slot) => slot.prop !== "children")
    .map((slot) => {
      let value = hole(slot);
      if (slot.id === "rows" && slot.type === ROW_ACCESSOR) value += "() ?? []";
      if (slot.kind === "child-template") value = `<>{${value}}</>`;
      if (slot.callbackArity !== undefined) {
        const args = Array.from({ length: slot.callbackArity }, (_, index) => `arg${index}`).join(
          ", ",
        );
        value = `(${args}) => { const handler = ${value}; if (handler !== undefined) handler(${args}); }`;
      }
      return `      ${slot.prop}={${value}}`;
    });
  const children = slots.find((slot) => slot.prop === "children");
  const source = [
    "// Generated by scripts/gen-derived-element-templates.mts; do not edit.",
    `// Source: ${exportName}'s checker-derived focused props.`,
    ...omitted.map((entry) => `// Omitted: ${entry.prop} (${entry.reason}).`),
    ...nestedOmissions.map((entry) => `// Omitted: ${entry}.`),
    ...(slots.some((slot) => slot.type.includes("JSX.Element"))
      ? ['import type { JSX } from "@solidjs/web";']
      : []),
    `import { ${exportName} } from "karst/catalog";`,
    'import { hole } from "karst/templates";',
    "",
    `/** ${input.description.replaceAll("*/", "* /")} */`,
    `export function ${templateName}() {`,
    "  return (",
    `    <${exportName}`,
    ...attributes,
    children === undefined ? "    />" : `    >{${hole(children)}}</${exportName}>`,
    "  );",
    "}",
    "",
  ].join("\n");
  return { exportName, status: "derived", templateName, source, slots, omitted };
}

/** A plain intrinsic container has no compound-component or state dependency. */
function plainContainer(symbol: ts.Symbol): boolean {
  const declaration = symbol.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined ||
    !ts.isArrowFunction(declaration.initializer)
  )
    return false;
  let found = false;
  let invalid = false;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      found = true;
      if (!CONTAINER_TAGS.has(node.tagName.getText())) invalid = true;
    }
    if (ts.isCallExpression(node) && /^(?:create|use)[A-Z]/u.test(node.expression.getText()))
      invalid = true;
    ts.forEachChild(node, visit);
  };
  visit(declaration.initializer.body);
  return found && !invalid;
}

/** Sidecars can name several ancestors; only the nearest declared ancestors own a child. */
function familyChildren(
  family: NonNullable<CatalogSidecar["entry"]["family"]> | undefined,
): ReadonlyMap<string, readonly string[]> {
  const children = new Map<string, string[]>();
  for (const [member, parents] of familyParents(family)) {
    for (const parent of parents) {
      const parts = children.get(parent) ?? [];
      parts.push(member);
      children.set(parent, parts);
    }
  }
  for (const parts of children.values()) parts.sort();
  return children;
}

/** Each family member's nearest declared ancestors; a member without ancestors is a root. */
function familyParents(
  family: NonNullable<CatalogSidecar["entry"]["family"]> | undefined,
): ReadonlyMap<string, readonly string[]> {
  if (family === undefined) return new Map();
  const ancestors = new Map(
    family.members.map((member) => [member.exportName, member.ancestors ?? []]),
  );
  const descendsFrom = (name: string, ancestor: string, visited = new Set<string>()): boolean => {
    if (visited.has(name)) return false;
    visited.add(name);
    return (ancestors.get(name) ?? []).some(
      (parent) => parent === ancestor || descendsFrom(parent, ancestor, visited),
    );
  };
  const parents = new Map<string, readonly string[]>();
  for (const member of family.members) {
    const candidates = [...new Set(member.ancestors ?? [])];
    const nearest = candidates.filter(
      (ancestor) =>
        !candidates.some((other) => other !== ancestor && descendsFrom(other, ancestor)),
    );
    if (nearest.length > 0) parents.set(member.exportName, nearest.sort());
  }
  return parents;
}

/** Complete source-owned census; every catalog component derives or records a closed exclusion. */
export function buildElementTemplates(input: {
  readonly checker: ts.TypeChecker;
  readonly entry: ts.SourceFile;
  readonly sidecars: readonly CatalogSidecar[];
}): {
  readonly derivations: readonly ElementDerivation[];
  readonly modules: ReadonlyMap<string, string>;
  readonly manifest: string;
} {
  const exports = publicValueExportsOf(input.checker, input.entry);
  const components = input.sidecars
    .flatMap((sidecar) => {
      const children = familyChildren(sidecar.entry.family);
      const parentsOf = familyParents(sidecar.entry.family);
      return Object.entries(sidecar.entry.facts).map(([exportName, fact]) => {
        const symbol = exports.get(exportName);
        if (symbol === undefined)
          throw new Error(`catalog component export missing: ${exportName}`);
        const resolved =
          (symbol.flags & ts.SymbolFlags.Alias) !== 0
            ? input.checker.getAliasedSymbol(symbol)
            : symbol;
        const parts = children.get(exportName) ?? [];
        return {
          checker: input.checker,
          exportName,
          symbol,
          description: fact.description,
          layer: sidecar.modulePath.startsWith("composite/")
            ? ("composite" as const)
            : plainContainer(resolved)
              ? ("layout" as const)
              : ("primitive" as const),
          parts,
          parents: parentsOf.get(exportName) ?? [],
        };
      });
    })
    .sort((a, b) => (a.exportName < b.exportName ? -1 : a.exportName > b.exportName ? 1 : 0));
  let derivations = components.map((component) =>
    deriveElementTemplate({
      ...component,
      childTemplates:
        component.parts.length === 0 ? undefined : component.parts.map((name) => `${name}Element`),
    }),
  );
  // Inclusion only shrinks. A part losing all of its children can exclude its parent, and a
  // family part whose nearest parents are all excluded has no valid place (a menu shortcut
  // outside its menu); stop only when every emitted reference names a surviving derivation.
  while (true) {
    const included = new Set(
      derivations.filter((row) => row.status === "derived").map((row) => row.exportName),
    );
    const next = components.map((component, index): ElementDerivation => {
      if (derivations[index]!.status === "excluded") return derivations[index]!;
      if (
        component.parents.length > 0 &&
        !component.parents.some((parent) => included.has(parent))
      ) {
        return {
          exportName: component.exportName,
          status: "excluded",
          reason: "family-part-without-parent",
        };
      }
      if (component.parts.length === 0) return derivations[index]!;
      const templates = component.parts
        .filter((name) => included.has(name))
        .map((name) => `${name}Element`);
      return deriveElementTemplate({ ...component, childTemplates: templates });
    });
    derivations = next;
    if (next.filter((row) => row.status === "derived").length === included.size) break;
  }
  const modules = new Map(
    derivations.flatMap((row) =>
      row.status === "derived"
        ? [
            [
              `${row.exportName.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase()}.gen.tsx`,
              row.source,
            ] as const,
          ]
        : [],
    ),
  );
  if (modules.size !== derivations.filter((row) => row.status === "derived").length)
    throw new Error("derived element filenames collide");
  const manifestRows = derivations.map((row) =>
    row.status === "derived"
      ? {
          exportName: row.exportName,
          status: row.status,
          templateName: row.templateName,
          omitted: row.omitted,
          ...(row.slots.some((slot) => slot.templates !== undefined)
            ? {
                children: row.slots
                  .filter((slot) => slot.templates !== undefined)
                  .map((slot) => ({ slot: slot.id, templates: slot.templates })),
              }
            : {}),
        }
      : row,
  );
  const manifest = [
    "// Generated by scripts/gen-derived-element-templates.mts; do not edit.",
    `export const ELEMENT_DERIVATIONS = ${JSON.stringify(manifestRows, null, 2)} as const;`,
    "",
  ].join("\n");
  return { derivations, modules, manifest };
}
