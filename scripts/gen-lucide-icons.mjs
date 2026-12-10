#!/usr/bin/env node
/**
 * Generate two catalog files from the installed `@lucide/solid`:
 *
 * - `packages/catalog/src/lucide-icons.gen.ts`: the icon names a template icon fill accepts. A name
 *   is valid when `@lucide/solid/icons/<name>` resolves under every condition of the installed
 *   package's `./icons/*` export (types, Solid source, ESM, CommonJS), so the page type-checks,
 *   renders in the browser and server-renders. Older names that only the Solid source carries are
 *   renames.
 * - `packages/catalog/src/icons.gen.tsx`: the icons Helm and `@karst/chat` draw (`CATALOG_ICONS`),
 *   each a plain SVG component over the icon's own data, read from its Solid source by AST and never
 *   evaluated. Helm and chat bundle these, so a page fetches no Lucide icon module for them.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const OUTPUT = join(REPO_ROOT, "packages/catalog/src/lucide-icons.gen.ts");
const ICONS_OUTPUT = join(REPO_ROOT, "packages/catalog/src/icons.gen.tsx");

/** The Lucide icons `@karst/catalog/icons` provides. Add a name here and run `pnpm catalog:regen`. */
const CATALOG_ICONS = [
  "activity",
  "arrow-down",
  "arrow-left",
  "arrow-left-right",
  "arrow-right",
  "arrow-up",
  "blocks",
  "book-open",
  "bot",
  "box",
  "check",
  "chevron-down",
  "chevron-right",
  "chevron-up",
  "circle-check",
  "circle-dashed",
  "circle-dot",
  "circle-play",
  "circle-exclamation-point",
  "circle-question-mark",
  "circle-stop",
  "code",
  "code-xml",
  "copy",
  "corner-down-right",
  "corner-up-left",
  "crosshair",
  "database",
  "ellipsis",
  "ellipsis-vertical",
  "external-link",
  "eye",
  "file",
  "file-code",
  "file-image",
  "file-pen-line",
  "file-text",
  "folder",
  "folder-open",
  "git-branch",
  "git-fork",
  "grip-vertical",
  "highlighter",
  "key-round",
  "layers",
  "lightbulb",
  "list-tree",
  "loader-circle",
  "lock",
  "log-in",
  "maximize",
  "maximize-2",
  "message-circle-question-mark",
  "message-square",
  "message-square-text",
  "mic",
  "minimize-2",
  "minus",
  "mouse-pointer-click",
  "move",
  "network",
  "panel-left",
  "panel-left-close",
  "panel-left-open",
  "paperclip",
  "pencil",
  "plug",
  "plus",
  "puzzle",
  "redo-2",
  "refresh-cw",
  "rotate-ccw",
  "rotate-ccw-clock",
  "route",
  "scroll-text",
  "search",
  "settings",
  "share-2",
  "sliders-horizontal",
  "split",
  "terminal",
  "trash",
  "triangle-exclamation-point",
  "undo-2",
  "wrench",
  "x",
  "zap",
];
const SVG_ELEMENTS = new Set(["path", "circle", "rect", "line", "polyline", "polygon", "ellipse"]);
const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/** The conditional targets of the `./icons/*` export, each with exactly one `*`. */
function iconTargets(manifest) {
  const row = manifest.exports?.["./icons/*"];
  if (row === null || typeof row !== "object")
    throw new TypeError("@lucide/solid has no ./icons/* conditional export");
  const targets = Object.entries(row).map(([condition, target]) => {
    if (typeof target !== "string" || target.split("*").length !== 2 || !target.startsWith("./"))
      throw new TypeError(`@lucide/solid ./icons/* ${condition} target is not a single-star path`);
    return { condition, target };
  });
  if (!targets.some((row) => row.condition === "solid"))
    throw new TypeError("@lucide/solid ./icons/* has no solid condition");
  return targets;
}

/** Names a target pattern matches in the package, by its directory listing. */
function namesOf(root, target) {
  const [prefix, suffix] = target.slice(2).split("*");
  const directory = join(root, prefix.slice(0, prefix.lastIndexOf("/") + 1));
  const stem = prefix.slice(prefix.lastIndexOf("/") + 1);
  if (!existsSync(directory)) return new Set();
  return new Set(
    readdirSync(directory)
      .filter((file) => file.startsWith(stem) && file.endsWith(suffix))
      .map((file) => file.slice(stem.length, file.length - suffix.length))
      .filter((name) => name !== "index"),
  );
}

/** A literal's plain value: strings, numbers, arrays and objects of them; anything else throws. */
function literalValue(node, where) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isArrayLiteralExpression(node))
    return node.elements.map((element) => literalValue(element, where));
  if (ts.isObjectLiteralExpression(node)) {
    const value = {};
    for (const property of node.properties) {
      if (
        !ts.isPropertyAssignment(property) ||
        !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      )
        throw new TypeError(`${where}: iconData holds a property that is not a plain key`);
      value[property.name.text] = literalValue(property.initializer, where);
    }
    return value;
  }
  throw new TypeError(`${where}: iconData holds a value that is not a literal`);
}

/** The `node` list of an icon's Solid source: `var iconData = { ..., node: [[tag, attrs], ...] }`. */
function iconNode(root, solidTarget, name) {
  const where = solidTarget.slice(2).replace("*", name);
  const source = ts.createSourceFile(
    where,
    readFileSync(join(root, where), "utf8"),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JSX,
  );
  let data;
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations)
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === "iconData" &&
        declaration.initializer
      )
        data = literalValue(declaration.initializer, where);
  }
  if (data === undefined || data.size !== 24 || !Array.isArray(data.node))
    throw new TypeError(`${where}: no 24-unit iconData with a node list`);
  return data.node.map((child) => {
    const [tag, attributes, children] = child;
    if (
      !SVG_ELEMENTS.has(tag) ||
      children !== undefined ||
      attributes === null ||
      typeof attributes !== "object"
    )
      throw new TypeError(`${where}: a node child is not a childless SVG shape`);
    const { key: _, ...rest } = attributes;
    for (const [attribute, value] of Object.entries(rest))
      if (
        !/^[a-z][a-z0-9-]*$/u.test(attribute) ||
        !(typeof value === "string" || typeof value === "number") ||
        /["{}<>&]/u.test(String(value))
      )
        throw new TypeError(`${where}: attribute ${attribute} is not a plain value`);
    return [tag, rest];
  });
}

const componentName = (name) =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

/** `icons.gen.tsx` for `CATALOG_ICONS`, each name checked against the importable set. */
export function catalogIconsSource() {
  const root = realpathSync(join(REPO_ROOT, "packages/catalog/node_modules/@lucide/solid"));
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const solidTarget = iconTargets(manifest).find((row) => row.condition === "solid").target;
  const names = [...new Set(CATALOG_ICONS)].sort(compare);
  if (names.length !== CATALOG_ICONS.length) throw new TypeError("CATALOG_ICONS repeats a name");
  const lines = [
    `// Generated by scripts/gen-lucide-icons.mjs from @lucide/solid ${manifest.version}; do not edit.`,
    "// Lucide icons (ISC: packages/catalog/src/solid/LICENSE.lucide) as plain SVG components, drawn as",
    "// Lucide draws them: a 24-unit box, a 2-unit round stroke in the text colour, hidden from assistive",
    "// technology. `size` sets width and height (24 by default); a class sizes it instead.",
    'import type { JSX } from "@solidjs/web";',
    'import { omit } from "solid-js";',
    "",
    "export interface IconProps {",
    "  readonly class?: string | undefined;",
    "  readonly size?: number | string | undefined;",
    "  readonly strokeWidth?: number | string | undefined;",
    "  readonly [attribute: `data-${string}`]: string | undefined;",
    "}",
    "",
    "function Svg(props: IconProps & { readonly children: JSX.Element }): JSX.Element {",
    '  const rest = omit(props, "size", "strokeWidth", "children");',
    "  return (",
    '    <svg xmlns="http://www.w3.org/2000/svg" width={props.size ?? 24} height={props.size ?? 24} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={props.strokeWidth ?? 2} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" {...rest}>',
    "      {props.children}",
    "    </svg>",
    "  );",
    "}",
  ];
  for (const name of names) {
    if (!existsSync(join(root, solidTarget.slice(2).replace("*", name))))
      throw new TypeError(`CATALOG_ICONS names ${name}, which @lucide/solid does not have`);
    const shapes = iconNode(root, solidTarget, name)
      .map(
        ([tag, attributes]) =>
          `<${tag} ${Object.entries(attributes)
            .map(([key, value]) => `${key}="${String(value)}"`)
            .join(" ")} />`,
      )
      .join("");
    lines.push(
      "",
      `/** Lucide's \`${name}\`. */`,
      `export function ${componentName(name)}(props: IconProps): JSX.Element {`,
      `  return <Svg {...props}>${shapes}</Svg>;`,
      "}",
    );
  }
  return `${lines.join("\n")}\n`;
}

export function lucideIconsSource() {
  const root = realpathSync(join(REPO_ROOT, "packages/catalog/node_modules/@lucide/solid"));
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const targets = iconTargets(manifest);
  const sets = targets.map(({ target }) => namesOf(root, target));
  const solid = sets[targets.findIndex((row) => row.condition === "solid")];
  const names = [...solid].filter((name) => sets.every((set) => set.has(name))).sort(compare);
  if (names.length === 0) throw new TypeError("@lucide/solid has no icon importable everywhere");
  const valid = new Set(names);
  // An older name's Solid source re-exports the current icon: `import { default as x } from "./house"`.
  const solidTarget = targets.find((row) => row.condition === "solid").target;
  const renames = {};
  for (const name of [...solid].filter((name) => !valid.has(name)).sort(compare)) {
    const source = readFileSync(join(root, solidTarget.slice(2).replace("*", name)), "utf8");
    const current = /from\s+"\.\/([a-z0-9-]+)"/u.exec(source)?.[1];
    if (current !== undefined && valid.has(current)) renames[name] = current;
  }
  return (
    `// Generated by scripts/gen-lucide-icons.mjs from @lucide/solid ${manifest.version}; do not edit.\n` +
    "/**\n" +
    " * The icon names a template icon fill accepts: each `@lucide/solid/icons/<name>` that resolves\n" +
    " * under every condition of the package's `./icons/*` export. Sorted.\n" +
    " */\n" +
    `export const LUCIDE_ICON_NAMES: readonly string[] = Object.freeze(JSON.parse(${JSON.stringify(JSON.stringify(names))}));\n` +
    "\n" +
    "/** Older icon names only the package's Solid source keeps, each to the name it is now. */\n" +
    `export const LUCIDE_ICON_RENAMES: Readonly<Record<string, string>> = Object.freeze(JSON.parse(${JSON.stringify(JSON.stringify(renames))}));\n`
  );
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    process.stderr.write("usage: node scripts/gen-lucide-icons.mjs [--check]\n");
    process.exitCode = 2;
  } else {
    try {
      for (const [output, source] of [
        [OUTPUT, lucideIconsSource()],
        [ICONS_OUTPUT, catalogIconsSource()],
      ]) {
        if (args[0] === "--check") {
          const current = existsSync(output) ? readFileSync(output, "utf8") : "";
          if (current !== source) {
            process.stderr.write(
              `lucide-icons: ${output.slice(REPO_ROOT.length + 1)} is stale; run pnpm catalog:regen\n`,
            );
            process.exitCode = 1;
          }
        } else writeFileIfChanged(output, source);
      }
    } catch (error) {
      process.stderr.write(
        `lucide-icons: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    }
  }
}
