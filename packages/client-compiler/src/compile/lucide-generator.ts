/**
 * Lucide's modules, generated from icon data on both sides. This file has no imports: release
 * assembly bundles it to `frozen/lucide/generate.mjs` for the Worker's loader hooks. Every function
 * is pure over its parameters, import targets included, so a module's bytes hash its static closure.
 *
 * The factory's call shape is what the JSX backend compiles Lucide's own
 * `(props) => <Icon {...props} icon={iconData} />` to on each side (`createComponent` on the DOM
 * target, a direct call on the SSR target), so hydration ids match Lucide's compiled source.
 */

/**
 * Names the output of this file's generators, on both sides. Bump it whenever that output changes:
 * a partition stores hashes of the generated client bytes, and decode refuses a partition recorded
 * under another version. The golden hashes in `test/lucide-generator.test.ts` fail until it moves.
 * The server's supplier (`lucide-read.ts`) is a release file, not generated output: it needs no bump.
 */
export const LUCIDE_GENERATOR_VERSION = 1;

/**
 * The export of the server factory's `supplier` module (`lucide-read.ts`). `iconLiteral(name)` takes
 * a data-file name and synchronously returns that icon's JSON literal text. It runs on an icon's
 * first render; the factory parses the text once and keeps the result, so the supplier only reads
 * bytes.
 */
export const LUCIDE_SUPPLIER_EXPORT = "iconLiteral";

export type LucideSide = "client" | "server";
export type LucideCoreName = "Icon" | "LucideContext" | "LucideProvider";
export type LucideBarrelEntry =
  | "@lucide/solid"
  | "@lucide/solid/icons"
  | "@lucide/solid/icons/index";
/** What a barrel export names: a data-file root, a core root export, or the `icons` object. */
export type LucideBarrelTarget =
  | { readonly icon: string }
  | { readonly core: LucideCoreName }
  | { readonly namespace: "icons" };
export type LucideBarrels = ReadonlyMap<LucideBarrelEntry, ReadonlyMap<string, LucideBarrelTarget>>;

/** `core` exports `Icon`, `LucideContext` and `LucideProvider`; `web` is the Solid web runtime. */
interface LucideClientFactoryUrls {
  readonly core: string;
  readonly web: string;
}
interface LucideServerFactoryUrls extends LucideClientFactoryUrls {
  /** A module exporting `iconLiteral` (`LUCIDE_SUPPLIER_EXPORT`). */
  readonly supplier: string;
}

export interface LucideIconInputs {
  readonly factory: string;
  /** Alias file name to its data-file target. */
  readonly aliases: { get(name: string): string | undefined };
  /** A data-file name's exact JSON literal text. */
  readonly literal: (name: string) => string;
}

/** Each icon root's URL comes from `iconUrl`; a client barrel imports those modules. */
interface LucideClientBarrelUrls {
  readonly core: string;
  readonly iconUrl: (name: string) => string;
}
/** A server barrel calls the factory by name, so importing it reads no icon data. */
interface LucideServerBarrelUrls {
  readonly core: string;
  readonly factory: string;
}
export interface LucideBarrelUrls {
  readonly client: LucideClientBarrelUrls;
  readonly server: LucideServerBarrelUrls;
}
export interface LucideFactoryUrls {
  readonly client: LucideClientFactoryUrls;
  readonly server: LucideServerFactoryUrls;
}

const text = (value: string): string => JSON.stringify(value);

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/**
 * The module that keeps one component per icon name. On the client an icon module passes its data.
 * On the server a barrel export passes none: the first render takes it from the supplier, unless
 * the icon's own module has passed it by then.
 */
export function factoryModule<S extends LucideSide>(side: S, urls: LucideFactoryUrls[S]): string {
  if (side === "client")
    return (
      `import { createComponent, mergeProps } from ${text(urls.web)};\n` +
      `import { Icon } from ${text(urls.core)};\n` +
      "const components = new Map();\n" +
      "export function icon(name, data) {\n" +
      "  let component = components.get(name);\n" +
      "  if (component === undefined) {\n" +
      "    component = (props) => createComponent(Icon, mergeProps(props, { icon: data }));\n" +
      "    components.set(name, component);\n" +
      "  }\n" +
      "  return component;\n" +
      "}\n"
    );
  const { supplier } = urls as LucideServerFactoryUrls;
  return (
    `import { mergeProps } from ${text(urls.web)};\n` +
    `import { Icon } from ${text(urls.core)};\n` +
    `import { ${LUCIDE_SUPPLIER_EXPORT} } from ${text(supplier)};\n` +
    "const entries = new Map();\n" +
    "export function icon(name, data) {\n" +
    "  let entry = entries.get(name);\n" +
    "  if (entry === undefined) {\n" +
    "    const created = {\n" +
    "      data,\n" +
    "      component: (props) => {\n" +
    `        created.data ??= JSON.parse(${LUCIDE_SUPPLIER_EXPORT}(name));\n` +
    "        return Icon(mergeProps(props, { icon: created.data }));\n" +
    "      },\n" +
    "    };\n" +
    "    entries.set(name, (entry = created));\n" +
    "  } else entry.data ??= data;\n" +
    "  return entry.component;\n" +
    "}\n"
  );
}

/** One icon's module, on either side. An alias yields its target's text. */
export function iconModule(name: string, inputs: LucideIconInputs): string {
  const root = inputs.aliases.get(name) ?? name;
  return (
    `import { icon } from ${text(inputs.factory)};\n` +
    `export default icon(${text(root)}, ${inputs.literal(root)});\n`
  );
}

function barrelRows(
  entry: LucideBarrelEntry,
  barrels: LucideBarrels,
): ReadonlyMap<string, LucideBarrelTarget> {
  const rows = barrels.get(entry);
  if (rows === undefined) throw new Error(`Lucide barrel table has no entry ${entry}`);
  return rows;
}

/**
 * A barrel's module. An icon root binds once however many names export it, the core names re-export
 * the core root, and `icons` matches Lucide's `import * as icons`: no prototype, keys in code unit
 * order, not extensible. Output is sorted, so the table's row order never changes the bytes.
 */
export function barrelModule<S extends LucideSide>(
  side: S,
  entry: LucideBarrelEntry,
  barrels: LucideBarrels,
  urls: LucideBarrelUrls[S],
): string {
  const rows = [...barrelRows(entry, barrels)].sort(([left], [right]) => compare(left, right));
  const iconRows = rows.flatMap(([exported, target]) =>
    "icon" in target ? [[exported, target.icon] as const] : [],
  );
  const coreNames = rows.flatMap(([exported, target]) =>
    "core" in target ? [target.core === exported ? exported : `${target.core} as ${exported}`] : [],
  );
  const namespace = rows.some(([, target]) => "namespace" in target)
    ? [...barrelRows("@lucide/solid/icons/index", barrels)]
        .flatMap(([exported, target]) =>
          "icon" in target ? [[exported, target.icon] as const] : [],
        )
        .sort(([left], [right]) => compare(left, right))
    : [];

  const roots = [...new Set([...iconRows, ...namespace].map(([, root]) => root))].sort(compare);
  const binding = new Map(roots.map((root, index) => [root, `a${index}`]));
  const local = (root: string): string => binding.get(root)!;

  const lines: string[] = [];
  if (side === "server") {
    const { factory } = urls as LucideServerBarrelUrls;
    if (roots.length > 0) lines.push(`import { icon } from ${text(factory)};`);
    for (const root of roots) lines.push(`const ${local(root)} = icon(${text(root)});`);
  } else {
    const { iconUrl } = urls as LucideClientBarrelUrls;
    for (const root of roots) lines.push(`import ${local(root)} from ${text(iconUrl(root))};`);
  }
  const names = iconRows.map(([exported, root]) => `${local(root)} as ${exported}`);
  if (names.length > 0) lines.push(`export { ${names.join(", ")} };`);
  if (coreNames.length > 0)
    lines.push(`export { ${coreNames.join(", ")} } from ${text(urls.core)};`);
  if (namespace.length > 0)
    lines.push(
      `export const icons = Object.freeze({ __proto__: null, ${namespace
        .map(([exported, root]) => `${exported}: ${local(root)}`)
        .join(", ")} });`,
    );
  return `${lines.join("\n")}\n`;
}
