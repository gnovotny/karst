/**
 * The export's own Vite transforms, run as the tree states them: `karst/commit-modes.ts` and
 * `karst/lucide-imports.ts` evaluate as CommonJS in place (a host module loader, a data: URL
 * import, is not needed). Lucide's transform reads the installed package with `node:fs`,
 * `node:module` and `node:path`; those read the build's file store, whose reads are asynchronous:
 * a read the transform makes that the build has not fetched stops the transform, the build fetches
 * it, and the transform runs again. Its one guarded read, the package's resolution, is fetched
 * before the first run, so the guard never sees a fetch.
 */
import { readText, type FileStore } from "@karst/dependencies/files";
import { resolveImport } from "@karst/dependencies/resolver";

import type { TabBuildTools } from "./build.js";
import { buildFault } from "./refusal.js";

/** `file`'s exports, its `require` answered from `modules`. */
export async function treeModule(
  tools: Pick<TabBuildTools, "build">,
  source: string,
  file: string,
  modules: Readonly<Record<string, unknown>> = {},
): Promise<Record<string, unknown>> {
  const js = await tools.build({
    stdin: { contents: source, loader: "ts", sourcefile: file },
    format: "cjs",
    write: false,
    tsconfigRaw: {},
    logLevel: "silent",
  });
  const module = { exports: {} as Record<string, unknown> };
  const require = (id: string): unknown => {
    if (Object.hasOwn(modules, id)) return modules[id];
    throw new Error(`${file} requires ${id}, which the Cloudflare build does not provide`);
  };
  try {
    // oxlint-disable-next-line typescript/no-implied-eval -- the tree's own transform, run as Vite would load it
    new Function("module", "exports", "require", js.outputFiles![0]!.text)(
      module,
      module.exports,
      require,
    );
  } catch (error) {
    // The exporter generates it: a module that does not load is Karst's fault.
    throw buildFault("cloudflare-build", `${file} does not load: ${(error as Error).message}`);
  }
  return module.exports;
}

/** A Vite transform the export generates, called with the context the tab build gives it. */
type ExportTransform = {
  transform(this: object, code: string, id: string): { code: string } | undefined;
};

/**
 * The export's own Vite transforms over Solid's directive output on the Worker, in its
 * `vite.config.ts` order: `karst/commit-modes.ts` (`commitModes(true)`), `karst/read-grants.ts`
 * (`readGrants()`), then `karst/authored-throws.ts` (`authoredThrows()`). `text` reads the tree;
 * each module the tree lacks is skipped. The returned function takes a module's server code and
 * tree-relative file; `refuse` turns a transform's `this.error` message into the build's refusal.
 */
export async function exportServerTransforms(
  tools: Pick<TabBuildTools, "build" | "babel">,
  text: (path: string) => string | undefined,
  refuse: (message: string, file: string) => Error,
): Promise<(code: string, file: string) => string> {
  const transforms: ExportTransform[] = [];
  for (const [file, make] of [
    [
      "karst/commit-modes.ts",
      (module) => (module.commitModes as (cloudflare: boolean) => ExportTransform)(true),
    ],
    ["karst/read-grants.ts", (module) => (module.readGrants as () => ExportTransform)()],
    ["karst/authored-throws.ts", (module) => (module.authoredThrows as () => ExportTransform)()],
  ] as const satisfies readonly (readonly [
    string,
    (module: Record<string, unknown>) => ExportTransform,
  ])[]) {
    const source = text(file);
    if (source !== undefined) transforms.push(make(await treeModule(tools, source, file)));
  }
  return (code, file) => {
    if (
      !/registerServerReference|use autocommit|use transaction|\bthrow\b|\bclass\s+[\w$]/u.test(
        code,
      )
    )
      return code;
    const context = {
      environment: { config: { consumer: "server" } },
      parse: (program: string) =>
        tools.babel.parseSync(program, {
          babelrc: false,
          configFile: false,
          sourceType: "module",
          parserOpts: { plugins: ["estree"] },
        })!.program,
      error: (message: string) => {
        throw refuse(message, file);
      },
    };
    for (const transform of transforms)
      code = transform.transform.call(context, code, file)?.code ?? code;
    return code;
  };
}

/** A read the build has not fetched yet. */
class Unfetched {
  constructor(readonly key: string) {}
}

function dirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
}

function join(...parts: string[]): string {
  const segments: string[] = [];
  for (const segment of parts.join("/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

/**
 * The export's `lucideImports()` transform over the build's file store: `code` with each named
 * Lucide icon imported from its own module, as the export's `vite build` serves it.
 */
export async function lucideImports(
  tools: Pick<TabBuildTools, "build">,
  source: string,
  files: FileStore,
  root: string,
): Promise<(code: string, id: string) => Promise<string>> {
  const fetched = new Map<string, string | boolean | null>();
  const known = (key: string) => {
    if (!fetched.has(key)) throw new Unfetched(key);
    return fetched.get(key)!;
  };
  const fetch = async (key: string): Promise<void> => {
    const [kind, value] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "exists") fetched.set(key, (await files.stat(value)) !== undefined);
    else if (kind === "read")
      fetched.set(
        key,
        (await files.stat(value))?.kind === "file" ? await readText(files, value) : null,
      );
    else {
      // Node's `require.resolve` from the export's `karst/` directory.
      const resolved = await resolveImport(
        files,
        value,
        `${root}/karst`,
        "require",
        new Map(),
        ["node", "require", "default"],
        false,
      );
      fetched.set(key, resolved.kind === "file" ? resolved.path : null);
    }
  };
  const fs = {
    existsSync: (path: string) => known(`exists:${path}`) as boolean,
    readFileSync: (path: string) => {
      const text = known(`read:${path}`);
      if (text === null) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return text;
    },
  };
  const createRequire = () => ({
    resolve: (specifier: string) => {
      const path = known(`resolve:${specifier}`);
      if (path === null) throw new Error(`Cannot find module '${specifier}'`);
      return path;
    },
  });
  const exports = await treeModule(tools, source, "karst/lucide-imports.ts", {
    "node:fs": fs,
    "node:module": { createRequire },
    "node:path": { dirname, join },
  });
  const plugin = (
    exports.lucideImports as () => {
      transform(code: string, id: string): { code: string } | undefined;
    }
  )();
  await fetch("resolve:@lucide/solid");
  return async (code, id) => {
    for (;;)
      try {
        return plugin.transform(code, id)?.code ?? code;
      } catch (error) {
        if (!(error instanceof Unfetched)) throw error;
        await fetch(error.key);
      }
  };
}
