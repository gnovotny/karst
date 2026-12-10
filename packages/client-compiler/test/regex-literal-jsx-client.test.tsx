// @vitest-environment jsdom
/**
 * A regex literal in JSX through the compiled client's Babel path: the canonical NF print of the
 * module is compiled by the installed Solid compiler with the client's backend options and run
 * against the installed `@solidjs/web`. A static attribute, a dynamic attribute and a child each
 * evaluate their literal natively.
 */
import { transformSync, type PluginItem } from "@babel/core";
import { createRequire } from "node:module";
import { flush } from "solid-js";
import * as web from "@solidjs/web";
import { afterEach, expect, test } from "vitest";

import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules, printProject } from "@karst/nf-transform";

import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  document.body.replaceChildren();
});

/** `source`'s NF print compiled by the Solid backend; returns its export `name`. */
async function compiled(source: string, name: string): Promise<(props: never) => unknown> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const out = transformSync(printProject(project)[0]!.text, {
    filename: "app/main.tsx",
    babelrc: false,
    configFile: false,
    presets: [[require.resolve("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  const bound: [local: string, imported: string][] = [];
  const code = out!
    .code!.replace(
      /import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?\n?/g,
      (_match, names: string, specifier: string) => {
        expect(specifier).toBe(JSX_BACKEND_OPTIONS.moduleName);
        for (const binding of names.split(",")) {
          const [imported, local = imported] = binding.trim().split(/\s+as\s+/);
          bound.push([local!, imported!]);
        }
        return "";
      },
    )
    .replace(/^export\s+/gm, "");
  const backend = web as unknown as Record<string, unknown>;
  return new Function(...bound.map(([local]) => local), `${code}\nreturn ${name};`)(
    ...bound.map(([, imported]) => backend[imported]),
  ) as (props: never) => unknown;
}

test("a regex literal in JSX runs natively in the compiled client", async () => {
  const Grey = await compiled(
    `export function Grey(props: { name: string }) {
  return (
    <p pattern={/a+/i} title={/Grey_-_(\\d+)/.exec(props.name)?.[1]}>
      {/x/.test(props.name) ? "x" : "-"}
    </p>
  );
}
`,
    "Grey",
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  disposers.push(web.render(() => Grey({ name: "Grey_-_42x" } as never) as never, host));
  flush();
  const p = host.querySelector("p")!;
  expect(p.getAttribute("pattern")).toBe("/a+/i");
  expect(p.getAttribute("title")).toBe("42");
  expect(p.textContent!.trim()).toBe("x");
});
