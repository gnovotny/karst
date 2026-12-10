/**
 * Shared checkout-built catalog fixture for the checker integration suites. One call runs the release
 * builders over the working tree, materializes an npm-shaped installed tree from the workspace
 * store (the real `karst/catalog`, Solid, the checker, and style packages), and reads its dependency
 * state. No archive is packed and no package manager installs anything.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { embeddedTemplate } from "../../cli/src/create-templates";
import { withFileLock } from "../../cli/test/helpers/installed-release";
import {
  solidCatalogFamilyExamples,
  solidCatalogUsageFragments,
} from "../../catalog/src/solid-roster/guidance-examples";
import { installedKarstRuntimeAuthority } from "../../project-service/src/index.js";
import type { InstalledKarstRuntimeAuthority } from "../../project-service/src/installed-runtime-authority.js";
import type { ProjectDependencies } from "../../project-service/src/project-dependencies.js";
import { testProjectDependencies } from "../../project-service/test/project-dependencies-fixture.js";

export const KARST_CHECKOUT = realpathSync(
  join(fileURLToPath(new URL(".", import.meta.url)), "../../.."),
);
export const CATALOG_SPECIFIER = "karst/catalog" as const;
export const MISSING_CATALOG_EXPORT = "NotACatalogExport";
export const NATIVE_INTRINSIC_INVALID_SOURCES = Object.freeze([
  ["boolean", 'export function App() { return <button disabled={"false"}>x</button>; }\n'],
  [
    "handler",
    "export function App() { return <button onClick={(_event: KeyboardEvent) => undefined}>x</button>; }\n",
  ],
  [
    "ref",
    "export function App() { return <button ref={(_element: SVGSVGElement) => undefined}>x</button>; }\n",
  ],
  ["property", "export function App() { return <textarea prop:notAProperty={1} />; }\n"],
] as const);

export type TemplateFile = { readonly path: string; readonly content: string };

export function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

export function digestFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function writeTemplateFiles(project: string, files: readonly TemplateFile[]): void {
  for (const file of files) {
    const path = join(project, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
  }
}

export type ChromiumPage = {
  on(event: "pageerror", handler: (error: Error) => void): void;
  on(event: "console", handler: (message: { type(): string; text(): string }) => void): void;
  on(
    event: "requestfailed",
    handler: (request: { failure(): { errorText: string } | null; url(): string }) => void,
  ): void;
  goto(url: string): Promise<unknown>;
  waitForFunction(fn: () => unknown): Promise<unknown>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg: A): Promise<unknown>;
  evaluate<T>(fn: () => T | Promise<T>): Promise<T>;
  evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
  getByRole(role: string, options: { name: string }): { click(): Promise<void> };
  locator(selector: string): {
    click(): Promise<void>;
    waitFor(options: { state: "attached" | "visible" }): Promise<void>;
  };
  close(): Promise<void>;
};
export type ChromiumBrowser = {
  newPage(options?: { viewport: { width: number; height: number } }): Promise<ChromiumPage>;
  close(): Promise<void>;
};
export const { chromium } = createRequire(
  join(fileURLToPath(new URL(".", import.meta.url)), "../../client-compiler/package.json"),
)("playwright") as {
  chromium: {
    launch(options: {
      channel: string;
      headless: boolean;
      args: readonly string[];
    }): Promise<ChromiumBrowser>;
  };
};

/** The empty starter's home page, which serves `/`; its `src/app.tsx` renders the Router. */
export const HOME_PAGE_PATH = "src/routes/index.tsx";

/** A home page whose Dialog opens from `trigger` and shows `body`. */
export function dialogExample(trigger: string, body: string): string {
  return (
    `import { Button, Dialog, DialogContent, DialogTrigger } from "karst/catalog";\n\n` +
    `export default function Home() {\n` +
    `  return (\n` +
    `    <Dialog>\n` +
    `      <DialogTrigger as={Button}>${trigger}</DialogTrigger>\n` +
    `      <DialogContent>${body}</DialogContent>\n` +
    `    </Dialog>\n` +
    `  );\n` +
    `}\n`
  );
}

export function usageFragmentComponentSource(fragment: string, exportName: string): string {
  const separator = fragment.indexOf("\n\n");
  if (separator < 0) throw new TypeError("catalog usage fragment has no import/body separator");
  const imports = fragment.slice(0, separator);
  const body = fragment.slice(separator + 2);
  if (!imports.includes('from "karst/catalog"') || body === "") {
    throw new TypeError("catalog usage fragment does not contain its public import and JSX body");
  }
  return `${imports}\n\nexport function ${exportName}() {\n  return (\n${body}\n  );\n}\n`;
}

function catalogExampleModulePath(familyId: string): string {
  const name = familyId.replace(/^family\//u, "");
  if (!/^[a-z]+(?:-[a-z]+)*$/u.test(name)) throw new TypeError(`invalid family id ${familyId}`);
  return `src/catalog-examples/${name}.tsx`;
}

function catalogExampleExportName(familyId: string, source: string): string {
  const matches = [...source.matchAll(/^export function ([A-Za-z_$][\w$]*)\s*\(/gmu)];
  if (matches.length !== 1) {
    throw new TypeError(`${familyId}: expected one named function export`);
  }
  return matches[0]![1]!;
}

export function catalogExampleProjectFiles(): readonly TemplateFile[] {
  const families = Object.entries(solidCatalogFamilyExamples).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const familyExports = families.map(([familyId, source]) =>
    catalogExampleExportName(familyId, source),
  );
  if (new Set(familyExports).size !== familyExports.length) {
    throw new TypeError("catalog examples must have unique named function exports");
  }
  const compoundUsagePath = "src/catalog-examples/usage-dialog.tsx";
  const iconUsagePath = "src/catalog-examples/usage-icon.tsx";
  const appImports = families.map(
    ([familyId], index) =>
      `import { ${familyExports[index]} as CatalogFamily${index} } from ${JSON.stringify(`../catalog-examples/${familyId.slice("family/".length)}`)};`,
  );
  const sections = families.map(
    ([familyId], index) =>
      `      <section id=${JSON.stringify(`catalog-family-${familyId.slice("family/".length)}`)}><CatalogFamily${index} /></section>`,
  );
  return Object.freeze([
    ...families.map(([familyId, content]) =>
      Object.freeze({
        path: catalogExampleModulePath(familyId),
        content,
      }),
    ),
    Object.freeze({
      path: compoundUsagePath,
      content: usageFragmentComponentSource(solidCatalogUsageFragments[1]!, "CatalogUsageDialog"),
    }),
    Object.freeze({
      path: iconUsagePath,
      content: usageFragmentComponentSource(solidCatalogUsageFragments[3]!, "CatalogUsageIcon"),
    }),
    // The home page renders every example.
    Object.freeze({
      path: HOME_PAGE_PATH,
      content: [
        ...appImports,
        'import { CatalogUsageDialog } from "../catalog-examples/usage-dialog";',
        'import { CatalogUsageIcon } from "../catalog-examples/usage-icon";',
        "",
        "export default function Home() {",
        "  return (",
        '    <main id="catalog-examples">',
        ...sections,
        '      <section id="catalog-usage-dialog"><CatalogUsageDialog /></section>',
        '      <section id="catalog-usage-icon"><CatalogUsageIcon /></section>',
        "    </main>",
        "  );",
        "}",
        "",
      ].join("\n"),
    }),
  ]);
}

function starterTemplateFiles(name: string): readonly TemplateFile[] {
  return embeddedTemplate(
    name,
    "file:.karst-release/karst.tgz",
    "npm",
    "11.18.0",
    undefined,
    [],
    true,
    "empty",
  ).files;
}

export interface CheckoutCatalogAuthority {
  readonly scratchRoot: string;
  /** npm-shaped installed tree materialized from the checkout build; no package manager ran. */
  readonly authorityRoot: string;
  readonly dependencies: ProjectDependencies;
  readonly runtime: InstalledKarstRuntimeAuthority;
  readonly manifestDigest: string;
  readonly lockDigest: string;
}

/** Runs the release builders into `target` and gives its authority root the starter compiler options. */
async function buildCheckoutRuntime(target: string): Promise<string> {
  const { prepareSourceRuntime } = (await import(sourceRuntimeScriptUrl())) as {
    prepareSourceRuntime(target: string): Promise<{ readonly root: string }>;
  };
  const prepared = await prepareSourceRuntime(target);
  const authorityRoot = join(prepared.root, "authority");
  // The bundler cases use the authority root as their project, so it carries the generated
  // project's compiler options. `vite/client` types belong to the dev server, which the
  // checkout authority does not install.
  const starterTsconfig = starterTemplateFiles("checker-checkout").find(
    (file) => file.path === "tsconfig.json",
  );
  if (starterTsconfig === undefined) throw new Error("starter template has no tsconfig.json");
  const tsconfig = JSON.parse(starterTsconfig.content) as {
    compilerOptions: Record<string, unknown>;
  };
  delete tsconfig.compilerOptions.types;
  writeFileSync(join(authorityRoot, "tsconfig.json"), `${JSON.stringify(tsconfig, null, 2)}\n`);
  return authorityRoot;
}

function sourceRuntimeScriptUrl(): string {
  return pathToFileURL(join(KARST_CHECKOUT, "packages/karst/scripts/prepare-source-runtime.mjs"))
    .href;
}

/** Reads the dependency state and installed runtime of a built authority root, read-only. */
async function acquireCheckoutAuthority(
  scratchRoot: string,
  authorityRoot: string,
): Promise<CheckoutCatalogAuthority> {
  const manifestPath = join(authorityRoot, "package.json");
  const lockPath = join(authorityRoot, "package-lock.json");
  const manifestDigest = digestFile(manifestPath);
  const lockDigest = digestFile(lockPath);
  const dependencies = await testProjectDependencies(authorityRoot);
  if (digestFile(manifestPath) !== manifestDigest || digestFile(lockPath) !== lockDigest) {
    throw new Error("reading the dependency state mutated manifest or lock bytes");
  }
  return Object.freeze({
    scratchRoot,
    authorityRoot,
    dependencies,
    runtime: installedKarstRuntimeAuthority(dependencies),
    manifestDigest,
    lockDigest,
  });
}

const SHARED_CHECKOUT_RUNTIME_ROOT = join(tmpdir(), "karst-shared-checkout-catalog");
/** Longer than any build; a caller's hard-linked copy keeps its bytes after the shared tree goes. */
const SHARED_CHECKOUT_RUNTIME_STALE_MS = 30 * 60 * 1000;

function sharedCheckoutRuntimeKey(
  sourceDigest: string,
  commit: string,
  npmVersion: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([sourceDigest, commit, npmVersion]))
    .digest("hex")
    .slice(0, 32);
}

/**
 * Checkout-built Karst runtime and dependency authority: the release builders emit the real
 * catalog and runtime from the working tree, the workspace store supplies every dependency, and
 * the release request selects the authority. Nothing is packed or installed by a package manager.
 *
 * The built runtime is shared by every caller whose checkout bytes, commit, and npm version
 * match: the first caller builds it under an exclusive file lock and later callers reuse it. A
 * runtime is filed under the key of the bytes its build actually read, so a checkout edited during
 * the build never labels a stale build as current. The shared runtime is never used in place:
 * each caller receives a private tree of hard links under its own `scratchRoot` (private
 * directories, shared read-only file bytes). A caller may add files to its authority root, as the
 * service does with project typings, but cannot rewrite a built file.
 */
export async function prepareSharedCheckoutCatalogAuthority(): Promise<CheckoutCatalogAuthority> {
  const { sourceDigest } = (await import(sourceRuntimeScriptUrl())) as {
    sourceDigest(): Promise<string>;
  };
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: KARST_CHECKOUT,
    encoding: "utf8",
  }).trim();
  const npmVersion = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
  const key = sharedCheckoutRuntimeKey(await sourceDigest(), commit, npmVersion);
  mkdirSync(SHARED_CHECKOUT_RUNTIME_ROOT, { recursive: true });
  const scratchRoot = mkdtempSync(join(tmpdir(), "karst-checkout-catalog-"));
  try {
    await withFileLock(join(SHARED_CHECKOUT_RUNTIME_ROOT, `${key}.lock`), async () => {
      let runtimeRoot = join(SHARED_CHECKOUT_RUNTIME_ROOT, key);
      if (existsSync(runtimeRoot)) {
        const now = new Date();
        utimesSync(runtimeRoot, now, now);
      } else {
        runtimeRoot = await buildSharedCheckoutRuntime();
      }
      execFileSync("cp", [
        "-al",
        join(runtimeRoot, "source-runtime"),
        join(scratchRoot, "source-runtime"),
      ]);
    });
    pruneStaleSharedCheckoutRuntimes();
    return await acquireCheckoutAuthority(
      scratchRoot,
      join(scratchRoot, "source-runtime", "authority"),
    );
  } catch (error) {
    rmSync(scratchRoot, { recursive: true, force: true });
    throw error;
  }
}

async function buildSharedCheckoutRuntime(): Promise<string> {
  const staging = mkdtempSync(join(SHARED_CHECKOUT_RUNTIME_ROOT, ".staging-"));
  try {
    await buildCheckoutRuntime(join(staging, "source-runtime"));
    // Callers hard-link these files; an in-place write through any link fails instead of
    // silently changing the shared bytes.
    execFileSync("find", [staging, "-type", "f", "-exec", "chmod", "a-w", "{}", "+"]);
    const marker = JSON.parse(
      readFileSync(join(staging, "source-runtime", ".karst-source-runtime.json"), "utf8"),
    ) as { readonly sourceDigest: string; readonly commit: string; readonly npmVersion: string };
    const built = join(
      SHARED_CHECKOUT_RUNTIME_ROOT,
      sharedCheckoutRuntimeKey(marker.sourceDigest, marker.commit, marker.npmVersion),
    );
    try {
      renameSync(staging, built);
    } catch (error) {
      // A concurrent caller already filed a runtime for the same bytes; use that one.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    }
    return built;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Removes shared runtimes, abandoned staging trees, and their locks untouched for a while. */
function pruneStaleSharedCheckoutRuntimes(): void {
  for (const entry of readdirSync(SHARED_CHECKOUT_RUNTIME_ROOT)) {
    const path = join(SHARED_CHECKOUT_RUNTIME_ROOT, entry);
    try {
      if (Date.now() - statSync(path).mtimeMs < SHARED_CHECKOUT_RUNTIME_STALE_MS) continue;
    } catch {
      continue;
    }
    rmSync(path, { recursive: true, force: true });
  }
}

/** Writes a starter project that selects the checkout authority; it owns no `node_modules`. */
export function createCheckoutProject(authority: CheckoutCatalogAuthority, name: string): string {
  const projectPath = join(authority.scratchRoot, "projects", name);
  mkdirSync(projectPath, { recursive: true });
  writeTemplateFiles(projectPath, starterTemplateFiles(name));
  return projectPath;
}

/** A running project service leaves read-only claim directories; restore write access first. */
export function removeCheckoutCatalogAuthority(
  authority: CheckoutCatalogAuthority | undefined,
): void {
  if (authority === undefined) return;
  const projects = join(authority.scratchRoot, "projects");
  try {
    for (const project of existsSync(projects)
      ? readdirSync(projects, { withFileTypes: true })
      : []) {
      if (!project.isDirectory()) continue;
      const claims = join(projects, project.name, ".karst/claims");
      if (!existsSync(claims)) continue;
      chmodSync(claims, 0o700);
      for (const entry of readdirSync(claims, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith(".")) {
          chmodSync(join(claims, entry.name), 0o700);
        }
      }
    }
  } finally {
    rmSync(authority.scratchRoot, { recursive: true, force: true });
  }
}
