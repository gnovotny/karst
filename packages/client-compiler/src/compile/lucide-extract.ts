/**
 * Reads the installed `@lucide/solid` for the generator (`lucide-generator.ts`). The generator
 * stands in for Lucide's own build, so extraction accepts only the source shapes the pinned package
 * has, checked by AST and never evaluated: anything else fails the partition compile.
 */
import { joinPath, readText, type FileStore } from "@karst/dependencies/files";

import { ClientCompileError } from "./contracts";
import type {
  LucideBarrelEntry,
  LucideBarrels,
  LucideBarrelTarget,
  LucideCoreName,
} from "./lucide-generator";

type Node = Readonly<Record<string, any>>;

const SOURCE = "dist/source";
const ROOT_BARREL = "lucide-solid.jsx";
const ICONS_BARREL = "icons/index.jsx";
const ICON_FILE = "Icon.jsx";
const CONTEXT_FILE = "context.jsx";
const TYPES_FILE = "types.jsx";
/** Lucide ships it, nothing imports it (`Icon.jsx` inlines its table), and it is not read. */
const UNREAD_FILES: ReadonlySet<string> = new Set(["defaultAttributes.jsx"]);
const CORE_CONTEXT_NAMES: readonly LucideCoreName[] = ["LucideContext", "LucideProvider"];

export interface LucideExtraction {
  readonly version: string;
  /** Data file name to its exact JSON literal text, `key` and `aliases` included. */
  readonly icons: ReadonlyMap<string, string>;
  /** Alias file name to its data file; there are no chains. */
  readonly aliases: ReadonlyMap<string, string>;
  /** Barrel entry to export name to target. An icon target always names a data file. */
  readonly barrels: LucideBarrels;
  /** The files the core root's facade imports, relative to the package. */
  readonly coreFiles: readonly string[];
}

export interface LucideDataSection {
  readonly bytes: Uint8Array;
  /** Data file name to `[offset, length]` in `bytes`. */
  readonly ranges: ReadonlyMap<string, readonly [offset: number, length: number]>;
}

const fail = (message: string, cause?: unknown): never => {
  throw new ClientCompileError("<ecosystem>", "closure", `@lucide/solid: ${message}`, cause);
};

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/**
 * The icon literals back to back in name order, each with its byte range. The bytes are also the
 * data digest's input: a JSON object delimits itself and each literal carries its own `name`.
 */
export function lucideDataSection(icons: ReadonlyMap<string, string>): LucideDataSection {
  const encoder = new TextEncoder();
  const encoded = [...icons]
    .sort(([left], [right]) => compare(left, right))
    .map(([name, literal]) => [name, encoder.encode(literal)] as const);
  const bytes = new Uint8Array(encoded.reduce((total, [, part]) => total + part.length, 0));
  const ranges = new Map<string, readonly [number, number]>();
  let offset = 0;
  for (const [name, part] of encoded) {
    bytes.set(part, offset);
    ranges.set(name, [offset, part.length]);
    offset += part.length;
  }
  return { bytes, ranges };
}

/**
 * `frozen/lucide/icons.bin` for the server loader. One JSON index line: `icons` (data-file name to
 * `[offset, length]` from the first byte after the newline, in file order), `aliases` (alias file to
 * data file) and `barrels`. Then the literals back to back, ending the file, so a reader can refuse
 * a truncated file by its bounds.
 *
 * `barrels` is JSON text inside the line, parsed only for a barrel import: most Workers import icons
 * by file, and parsing the tables with the line would take most of a first icon's import. It holds
 * `@lucide/solid`, which `@lucide/solid/icons` shares, and `@lucide/solid/icons/index`, each export
 * name to a `LucideBarrelTarget`, written as the bare data-file name for an icon target.
 */
export function lucideIconsFile(extraction: LucideExtraction): Uint8Array {
  const { bytes, ranges } = lucideDataSection(extraction.icons);
  const table = (entry: LucideBarrelEntry) =>
    Object.fromEntries(
      [...(extraction.barrels.get(entry) ?? fail(`no barrel table for ${entry}`))].map(
        ([name, target]) => [name, "icon" in target ? target.icon : target],
      ),
    );
  const line = new TextEncoder().encode(
    `${JSON.stringify({
      icons: Object.fromEntries(ranges),
      aliases: Object.fromEntries(extraction.aliases),
      barrels: JSON.stringify({
        "@lucide/solid": table("@lucide/solid"),
        "@lucide/solid/icons/index": table("@lucide/solid/icons/index"),
      }),
    })}\n`,
  );
  const file = new Uint8Array(line.length + bytes.length);
  file.set(line);
  file.set(bytes, line.length);
  return file;
}

/** Every `.jsx` under `directory`, relative to it; other files, source maps included, are ignored. */
async function jsxFiles(files: FileStore, directory: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await files.list(joinPath(directory, prefix))) {
    const relative = `${prefix}${entry.name}`;
    if (entry.kind === "directory")
      found.push(...(await jsxFiles(files, directory, `${relative}/`)));
    else if (relative.endsWith(".jsx")) {
      if (entry.kind !== "file") fail(`${relative} is not a file`);
      found.push(relative);
    }
  }
  return found;
}

/** A plain JSON value from an expression's AST; anything else is refused. */
function literalValue(node: Node, file: string): unknown {
  if (node.type === "Literal") {
    const { value } = node;
    if (typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
  } else if (node.type === "ArrayExpression") {
    return (node.elements as (Node | null)[]).map((element) =>
      element === null
        ? fail(`${file} has an array hole in iconData`)
        : literalValue(element, file),
    );
  } else if (node.type === "ObjectExpression") {
    const object: Record<string, unknown> = {};
    for (const property of node.properties as Node[]) {
      const key = plainKey(property);
      if (key === undefined || key === "__proto__" || Object.hasOwn(object, key))
        return fail(`${file} has a property of iconData that is not plain data`);
      object[key] = literalValue(property.value as Node, file);
    }
    return object;
  }
  return fail(`${file} has a value in iconData that is not a plain literal`);
}

function plainKey(property: Node): string | undefined {
  if (
    property.type !== "Property" ||
    property.kind !== "init" ||
    property.computed === true ||
    property.method === true ||
    property.shorthand === true
  )
    return undefined;
  const key = property.key as Node;
  if (key.type === "Identifier") return key.name as string;
  return key.type === "Literal" && typeof key.value === "string" ? key.value : undefined;
}

const isIdentifier = (node: Node | null | undefined, name: string): boolean =>
  node?.type === "Identifier" && node.name === name;

/** The one declarator of `var <id> = <init>`, or undefined for any other statement. */
function soleDeclarator(statement: Node | undefined): Node | undefined {
  if (statement?.type !== "VariableDeclaration" || statement.declarations.length !== 1)
    return undefined;
  const declarator = statement.declarations[0] as Node;
  return declarator.id.type === "Identifier" ? declarator : undefined;
}

/** The local name behind `export { <local> as default }`, the statement's only specifier. */
function defaultExportLocal(statement: Node | undefined): string | undefined {
  if (
    statement?.type !== "ExportNamedDeclaration" ||
    statement.source !== null ||
    statement.declaration !== null ||
    statement.specifiers.length !== 1
  )
    return undefined;
  const specifier = statement.specifiers[0] as Node;
  return specifier.exported.name === "default" ? (specifier.local.name as string) : undefined;
}

/** `(<props>) => <Icon {...<props>} icon={iconData} />`. */
function isIconWrapper(node: Node | undefined): boolean {
  if (node?.type !== "ArrowFunctionExpression" || node.params.length !== 1) return false;
  const props = node.params[0] as Node;
  const element = node.body as Node;
  if (props.type !== "Identifier" || element.type !== "JSXElement") return false;
  const opening = element.openingElement as Node;
  const [spread, icon] = opening.attributes as Node[];
  return (
    element.children.length === 0 &&
    opening.name.type === "JSXIdentifier" &&
    opening.name.name === "Icon" &&
    opening.attributes.length === 2 &&
    spread?.type === "JSXSpreadAttribute" &&
    isIdentifier(spread.argument as Node, props.name as string) &&
    icon?.type === "JSXAttribute" &&
    icon.name.name === "icon" &&
    icon.value?.type === "JSXExpressionContainer" &&
    isIdentifier(icon.value.expression as Node, "iconData")
  );
}

/** A data file's literal: `import Icon from "../Icon"`, `iconData`, the wrapper, its default export. */
function dataFileLiteral(body: readonly Node[], name: string, file: string): string | undefined {
  const [icon, data, wrapper, alias, exported] = body;
  const dataDeclarator = soleDeclarator(data);
  const wrapperDeclarator = soleDeclarator(wrapper);
  const aliasDeclarator = soleDeclarator(alias);
  if (
    body.length !== 5 ||
    icon?.type !== "ImportDeclaration" ||
    icon.source.value !== "../Icon" ||
    icon.specifiers.length !== 1 ||
    icon.specifiers[0].type !== "ImportDefaultSpecifier" ||
    icon.specifiers[0].local.name !== "Icon" ||
    dataDeclarator?.id.name !== "iconData" ||
    dataDeclarator.init?.type !== "ObjectExpression" ||
    !isIconWrapper(wrapperDeclarator?.init as Node | undefined) ||
    !isIdentifier(
      aliasDeclarator?.init as Node | undefined,
      wrapperDeclarator?.id.name as string,
    ) ||
    defaultExportLocal(exported) !== aliasDeclarator?.id.name
  )
    return undefined;
  const value = literalValue(dataDeclarator.init as Node, file) as Record<string, unknown>;
  if (value.name !== name) fail(`${file} names its icon ${String(value.name)}`);
  return JSON.stringify(value);
}

/** An alias file's target: the default of `./<name>`, re-exported as its default. */
function aliasFileTarget(body: readonly Node[]): string | undefined {
  const [imported, exported] = body;
  if (
    body.length !== 2 ||
    imported?.type !== "ImportDeclaration" ||
    imported.specifiers.length !== 1
  )
    return undefined;
  const specifier = imported.specifiers[0] as Node;
  const source = imported.source.value as string;
  return specifier.type === "ImportSpecifier" &&
    specifier.imported.name === "default" &&
    defaultExportLocal(exported) === specifier.local.name &&
    /^\.\/[^/]+$/u.test(source)
    ? source.slice(2)
    : undefined;
}

/** `lucide-solid.jsx` and the barrels it stars, read for their export names. */
class BarrelWalk {
  private readonly tables = new Map<string, ReadonlyMap<string, LucideBarrelTarget>>();
  readonly visited = new Set<string>();

  constructor(
    private readonly bodyOf: (file: string) => readonly Node[] | undefined,
    private readonly dataFiles: ReadonlySet<string>,
    private readonly aliases: ReadonlyMap<string, string>,
  ) {}

  /** The source file of a relative specifier, as written with neither extension nor index. */
  private resolve(from: string, specifier: string): string {
    const directory = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const relative = joinPath(`/${directory}`, specifier).slice(1);
    for (const candidate of [`${relative}.jsx`, `${relative}/index.jsx`])
      if (this.bodyOf(candidate) !== undefined) return candidate;
    return fail(`${from} imports ${specifier}, which is not a source file`);
  }

  private defaultOf(file: string): LucideBarrelTarget {
    if (file === ICON_FILE) return { core: "Icon" };
    const name = file.startsWith("icons/") ? file.slice("icons/".length, -".jsx".length) : "";
    const target = this.aliases.get(name) ?? name;
    if (!this.dataFiles.has(target)) fail(`a barrel imports the default of ${file}`);
    return { icon: target };
  }

  table(file: string): ReadonlyMap<string, LucideBarrelTarget> {
    const known = this.tables.get(file);
    if (known !== undefined) return known;
    this.visited.add(file);
    const table =
      file === CONTEXT_FILE
        ? new Map(CORE_CONTEXT_NAMES.map((name) => [name, { core: name }] as const))
        : file === TYPES_FILE
          ? new Map<string, LucideBarrelTarget>()
          : this.walk(file);
    this.tables.set(file, table);
    return table;
  }

  private walk(file: string): ReadonlyMap<string, LucideBarrelTarget> {
    const locals = new Map<string, LucideBarrelTarget>();
    const table = new Map<string, LucideBarrelTarget>();
    const stars: string[] = [];
    const body = this.bodyOf(file)!;
    for (const statement of body) {
      if (statement.type === "ImportDeclaration" && statement.specifiers.length === 1) {
        const specifier = statement.specifiers[0] as Node;
        const target = this.resolve(file, statement.source.value as string);
        if (specifier.type === "ImportSpecifier" && specifier.imported.name === "default") {
          locals.set(specifier.local.name as string, this.defaultOf(target));
          continue;
        }
        if (specifier.type === "ImportNamespaceSpecifier" && target === ICONS_BARREL) {
          this.table(target);
          locals.set(specifier.local.name as string, { namespace: "icons" });
          continue;
        }
      } else if (statement.type === "ExportAllDeclaration" && statement.exported === null) {
        stars.push(this.resolve(file, statement.source.value as string));
        continue;
      } else if (
        statement.type === "ExportNamedDeclaration" &&
        statement.source === null &&
        statement.declaration === null
      ) {
        continue;
      }
      fail(`${file} has a statement that is not a barrel re-export`);
    }
    for (const statement of body) {
      if (statement.type !== "ExportNamedDeclaration") continue;
      for (const specifier of statement.specifiers as Node[]) {
        const target = locals.get(specifier.local.name as string);
        if (target === undefined) fail(`${file} exports ${specifier.local.name}, not an import`);
        if (typeof specifier.exported.name !== "string") fail(`${file} exports a string name`);
        table.set(specifier.exported.name as string, target!);
      }
    }
    const locallyExported = new Set(table.keys());
    for (const star of stars)
      for (const [name, target] of this.table(star)) {
        if (locallyExported.has(name)) continue;
        const prior = table.get(name);
        // Equal targets are one binding; different ones would leave the name ambiguous.
        if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(target))
          fail(`${file} star-exports ${name} from two different modules`);
        table.set(name, target);
      }
    return table;
  }
}

/** The core's shape: the facade's two files, importing nothing else of the package. */
function checkCore(bodyOf: (file: string) => readonly Node[] | undefined): void {
  const relativeImports = (file: string): string[] =>
    (bodyOf(file) ?? fail(`${SOURCE}/${file} is missing`))
      .filter((statement) => statement.type === "ImportDeclaration")
      .map((statement) => statement.source.value as string)
      .filter((source) => source.startsWith("."));
  const exportsOf = (file: string): string[] =>
    bodyOf(file)!
      .filter((statement) => statement.type === "ExportNamedDeclaration")
      .flatMap((statement) =>
        (statement.specifiers as Node[]).map((specifier) => specifier.exported.name as string),
      )
      .sort(compare);
  const icon = JSON.stringify([relativeImports(ICON_FILE), exportsOf(ICON_FILE)]);
  const context = JSON.stringify([relativeImports(CONTEXT_FILE), exportsOf(CONTEXT_FILE)]);
  if (icon !== JSON.stringify([["./context"], ["default"]]))
    fail(`${ICON_FILE} has an unknown import or export shape`);
  if (context !== JSON.stringify([[], [...CORE_CONTEXT_NAMES]]))
    fail(`${CONTEXT_FILE} has an unknown import or export shape`);
  if ((bodyOf(TYPES_FILE) ?? fail(`${SOURCE}/${TYPES_FILE} is missing`)).length !== 0)
    fail(`${TYPES_FILE} is no longer empty`);
}

/** The package name and the `solid` source of each export; the generator depends on all of them. */
function checkManifest(text: string): string {
  const manifest = JSON.parse(text) as {
    name?: unknown;
    version?: unknown;
    exports?: Record<string, { solid?: unknown }>;
  };
  const exported = Object.entries(manifest.exports ?? {})
    .map(([key, conditions]) => `${key}=${String(conditions.solid)}`)
    .sort(compare);
  const expected = [
    `.=./${SOURCE}/${ROOT_BARREL}`,
    `./icons=./${SOURCE}/${ROOT_BARREL}`,
    `./icons/*=./${SOURCE}/icons/*.jsx`,
  ].sort(compare);
  if (manifest.name !== "@lucide/solid" || JSON.stringify(exported) !== JSON.stringify(expected))
    fail(`package.json has unknown exports: ${exported.join(", ")}`);
  if (typeof manifest.version !== "string") fail("package.json has no version");
  return manifest.version as string;
}

/** Reads and validates the package at `packageRoot`. Throws `ClientCompileError` on any other shape. */
export async function extractLucide(
  files: FileStore,
  packageRoot: string,
): Promise<LucideExtraction> {
  const { parseAst } = await import("rolldown/parseAst");
  const version = checkManifest(await readText(files, joinPath(packageRoot, "package.json")));
  const source = joinPath(packageRoot, SOURCE);
  const bodies = new Map<string, readonly Node[]>();
  for (const file of (await jsxFiles(files, source)).sort(compare)) {
    const code = await readText(files, joinPath(source, file));
    try {
      bodies.set(
        file,
        (parseAst(code, { lang: "jsx", sourceType: "module" }, file) as unknown as Node)
          .body as Node[],
      );
    } catch (cause) {
      fail(`${SOURCE}/${file} does not parse`, cause);
    }
  }

  const icons = new Map<string, string>();
  const aliases = new Map<string, string>();
  for (const [file, body] of bodies) {
    if (!file.startsWith("icons/") || file === ICONS_BARREL) continue;
    const name = file.slice("icons/".length, -".jsx".length);
    const shown = `${SOURCE}/${file}`;
    if (name.includes("/")) fail(`${shown} is not a known icon file`);
    const literal = dataFileLiteral(body, name, shown);
    if (literal !== undefined) {
      icons.set(name, literal);
      continue;
    }
    const target = aliasFileTarget(body);
    if (target === undefined) fail(`${shown} is not a known icon file`);
    aliases.set(name, target!);
  }
  for (const [alias, target] of aliases)
    if (!icons.has(target))
      fail(`${SOURCE}/icons/${alias}.jsx aliases ${target}, which is not a data file`);

  const bodyOf = (file: string) => bodies.get(file);
  checkCore(bodyOf);
  const walk = new BarrelWalk(bodyOf, new Set(icons.keys()), aliases);
  const root = walk.table(ROOT_BARREL);
  const iconsIndex = walk.table(ICONS_BARREL);
  const roots = new Set(
    [...iconsIndex.values()].flatMap((target) => ("icon" in target ? [target.icon] : [])),
  );
  if (
    iconsIndex.size !== icons.size ||
    roots.size !== icons.size ||
    [...iconsIndex.values()].some((target) => !("icon" in target))
  )
    fail(`${ICONS_BARREL} is not one re-export per data file`);
  for (const file of bodies.keys())
    if (
      !file.startsWith("icons/") &&
      !walk.visited.has(file) &&
      !UNREAD_FILES.has(file) &&
      file !== ICON_FILE
    )
      fail(`${SOURCE}/${file} is not a known source file`);

  const barrels = new Map<LucideBarrelEntry, ReadonlyMap<string, LucideBarrelTarget>>([
    ["@lucide/solid", root],
    ["@lucide/solid/icons", root],
    ["@lucide/solid/icons/index", iconsIndex],
  ]);
  return {
    version,
    icons,
    aliases,
    barrels,
    coreFiles: [`${SOURCE}/${ICON_FILE}`, `${SOURCE}/${CONTEXT_FILE}`],
  };
}
