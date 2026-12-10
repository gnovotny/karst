/**
 * The JSX asset URLs `@solidjs/vite-plugin` 3.0.1's `transformAssetUrls` turns into imports: a
 * relative URL (`./`, `../`) in an asset attribute of an `img`, `source`, `video`, `image` or `use`
 * element, whose file Vite then emits. The Cloudflare build does not port that pass, so such a URL
 * refuses instead of reaching the page unresolved. A root URL (`/logo.svg`, from `public/`) and an
 * external or data URL build as written.
 */
// oxlint-disable typescript/no-explicit-any -- Babel's AST comes from the caller's @babel/core

const ASSET_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  img: ["src", "srcset"],
  source: ["src", "srcset"],
  video: ["src", "poster"],
  image: ["href", "xlink:href"],
  use: ["href", "xlink:href"],
};
const MAY_HAVE_ASSET_URLS = /<(?:img|source|video|image|use)[\s/>]/u;
const RELATIVE = /^\.{1,2}\//u;

/** Whether `code` may hold an asset URL the pass would rewrite. */
export function mayHaveAssetUrls(code: string): boolean {
  return MAY_HAVE_ASSET_URLS.test(code);
}

function stringValue(value: any): string | null {
  if (value.type === "StringLiteral") return value.value;
  if (value.type !== "JSXExpressionContainer") return null;
  const inner = value.expression;
  if (inner.type === "StringLiteral") return inner.value;
  if (inner.type === "TemplateLiteral" && inner.expressions.length === 0)
    return inner.quasis[0].value.cooked ?? null;
  return null;
}

/**
 * A Babel plugin that calls `found` with the element and attribute (`<img src>`) and the URL of the
 * first relative asset URL, then stops the transform.
 */
export function relativeAssetUrlsPlugin(found: (site: string, url: string) => void): object {
  return {
    name: "karst-cloudflare-relative-asset-urls",
    // On entering the program, before Solid's JSX transform replaces the elements.
    visitor: {
      Program(program: any) {
        program.traverse({ JSXOpeningElement: visit });
      },
    },
  };
  function visit(path: any): void {
    const node = path.node;
    if (node.name.type !== "JSXIdentifier") return;
    const attributes = ASSET_ATTRIBUTES[node.name.name];
    if (attributes === undefined) return;
    for (const attribute of node.attributes) {
      if (attribute.type !== "JSXAttribute" || !attribute.value) continue;
      const name =
        attribute.name.type === "JSXNamespacedName"
          ? `${attribute.name.namespace.name}:${attribute.name.name.name}`
          : attribute.name.name;
      if (!attributes.includes(name)) continue;
      const value = stringValue(attribute.value);
      if (value === null || value.includes("data:")) continue;
      const urls =
        name === "srcset"
          ? value.split(",").map((candidate) => candidate.trim().split(/\s+/u)[0] ?? "")
          : [value];
      const url = urls.find((candidate) => RELATIVE.test(candidate));
      if (url === undefined) continue;
      found(`<${node.name.name} ${name}>`, url);
      throw new Error(`relative asset URL ${url}`);
    }
  }
}
