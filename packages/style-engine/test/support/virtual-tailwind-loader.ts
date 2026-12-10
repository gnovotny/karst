/** Test loader: the pinned Tailwind stylesheets plus caller-supplied frozen CSS, under `host://style/`. */
import { resolveTailwindStylesheet } from "../../src/authority";
import { INTERNAL_CSS_ENTRY_PATH } from "../../src/css-entry";

export function virtualTailwindLoadStylesheet(frozenCss: Readonly<Record<string, string>> = {}) {
  return {
    base: "host://style/",
    async loadStylesheet(id: string, base: string) {
      const resolved = resolveTailwindStylesheet(id);
      if (resolved.ok) {
        return {
          path: resolved.value.path,
          content: resolved.value.content,
          base: resolved.value.base,
        };
      }
      const importer = base.startsWith("host://style/")
        ? base.slice("host://style/".length)
        : INTERNAL_CSS_ENTRY_PATH;
      const parts = importer.includes("/")
        ? importer.slice(0, importer.lastIndexOf("/")).split("/")
        : [];
      for (const part of id.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") parts.pop();
        else parts.push(part);
      }
      const specifier = parts.join("/");
      const content = frozenCss[id] ?? frozenCss[specifier];
      if (typeof content === "string") {
        return {
          path: specifier,
          content,
          base: `host://style/${specifier}`,
        };
      }
      throw new Error(`virtual Tailwind loader has no stylesheet ${JSON.stringify(id)}`);
    },
  };
}
