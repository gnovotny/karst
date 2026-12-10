import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildPageView,
  pageViewSourcePaths,
  type PageViewBindings,
} from "../../src/page-view-build";
// The module's plain values: this project does not compile Solid's JSX in `internal.tsx`.
import { GITHUB_MARK_PATH, KARST_SOURCE_URL } from "../../../catalog/src/internal/constants";

const BINDINGS: PageViewBindings = {
  base: `/m/r/b3-${"a".repeat(32)}.js`,
  catalog: `/m/r/b3-${"c".repeat(32)}.js`,
  stylesheets: [`/__karst/project/shell/stylesheet/b3:${"d".repeat(32)}`],
};

/** Every import specifier of an ES module, static and dynamic. */
const imports = (code: string): string[] =>
  [...code.matchAll(/\b(?:from|import)\s*\(?\s*"([^"]+)"/gu)].map((match) => match[1]!);

const temp = await mkdtemp(join(tmpdir(), "page-view-build-"));
afterAll(() => rm(temp, { recursive: true, force: true }));

/** A view root holding `page-view.tsx` with `source`, beside an `outside.ts` it must not bundle. */
async function view(name: string, source: string): Promise<string> {
  const root = join(temp, name, "page-view");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "page-view.tsx"), source);
  await writeFile(
    join(root, "../outside.ts"),
    "export type Outside = 1;\nexport const outside = 1;\n",
  );
  return root;
}

describe("launcher view build", () => {
  it("binds the view's Solid and catalog imports to the release URLs and nothing else", async () => {
    const code = new TextDecoder().decode(await buildPageView(BINDINGS));
    expect(new Set(imports(code))).toEqual(new Set([BINDINGS.base, BINDINGS.catalog]));
    expect(code).toContain(JSON.stringify(BINDINGS.stylesheets));
    expect(await pageViewSourcePaths()).toContain(
      "packages/browser-runtime/web/page-view/page-view.tsx",
    );
  });

  it("bundles `@karst/catalog/internal` as an assembly input, and the static screen draws its GitHub link", async () => {
    const code = new TextDecoder().decode(await buildPageView(BINDINGS));
    expect(code).toContain(KARST_SOURCE_URL);
    expect(await pageViewSourcePaths()).toEqual(
      expect.arrayContaining([
        "packages/catalog/src/internal/constants.ts",
        "packages/catalog/src/internal/internal.tsx",
      ]),
    );
    // `index.html` cannot import the module: its copy of the link and the mark must match it.
    const launcher = await readFile(new URL("../../web/index.html", import.meta.url), "utf8");
    expect(launcher).toContain(`href="${KARST_SOURCE_URL}"`);
    expect(launcher).toContain(`d="${GITHUB_MARK_PATH}"`);
  });

  it("leaves the view's stories out of its assembly inputs, so editing one keeps the image version", async () => {
    const paths = await pageViewSourcePaths();
    expect(paths).toContain("packages/browser-runtime/web/page-view/launcher-screen.ts");
    expect(paths.filter((path) => path.endsWith(".stories.tsx"))).toEqual([]);
  });

  it("refuses bindings that are not release module or shell stylesheet paths", async () => {
    await expect(
      buildPageView({ ...BINDINGS, catalog: "https://cdn.example/catalog.js" }),
    ).rejects.toThrow(/not a release module URL/u);
    await expect(buildPageView({ ...BINDINGS, stylesheets: ["/host/page.css"] })).rejects.toThrow(
      /not shell stylesheet paths/u,
    );
  });

  it("refuses an unbound package import and a relative import out of the view's directory", async () => {
    const unbound = await view("unbound", 'import { x } from "lodash";\nexport const y = x;\n');
    await expect(buildPageView(BINDINGS, unbound)).rejects.toThrow(/may import only/u);
    const escaping = await view(
      "escaping",
      'import { outside } from "../outside";\nexport const y = outside;\n',
    );
    await expect(buildPageView(BINDINGS, escaping)).rejects.toThrow(
      /may not import \.\.\/outside/u,
    );
    // A type-only import is erased before resolution, so it may name a file outside.
    const typed = await view(
      "typed",
      'import type { Outside } from "../outside";\nimport { render } from "@solidjs/web";\nexport const y: Outside = 1;\nrender(() => <p>{y}</p>, document.body);\n',
    );
    const code = new TextDecoder().decode(await buildPageView(BINDINGS, typed));
    expect(new Set(imports(code))).toEqual(new Set([BINDINGS.base]));
  });
});
