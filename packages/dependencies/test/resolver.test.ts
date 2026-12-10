import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, test } from "vitest";

import { memoryFileStore, readText } from "../src/files";
import { diskFileStore } from "../src/files-node";
import { resolveImport, WORKER_IMPORT_CONDITIONS } from "../src/resolver";

const json = (value: unknown): string => JSON.stringify(value);

describe("exports and imports conditions", () => {
  const files = memoryFileStore({
    "/app/package.json": json({ name: "app", private: true }),
    "/app/node_modules/cond/package.json": json({
      name: "cond",
      version: "1.0.0",
      exports: {
        ".": {
          node: "./node.js",
          require: "./main.cjs",
          solid: "./solid.jsx",
          import: "./esm.js",
          default: "./default.js",
        },
        "./feature": { browser: "./feature-browser.js", default: "./feature.js" },
        "./only-node": { node: "./only-node.js" },
      },
    }),
    "/app/node_modules/cond/node.js": "",
    "/app/node_modules/cond/main.cjs": "",
    "/app/node_modules/cond/solid.jsx": "",
    "/app/node_modules/cond/esm.js": "",
    "/app/node_modules/cond/feature-browser.js": "",
    "/app/node_modules/cond/feature.js": "",
    "/app/node_modules/cond/hidden.js": "",
    "/app/node_modules/jwt/package.json": json({
      name: "jwt",
      version: "3.0.0",
      exports: "./lib/index.js",
      imports: {
        "#crypto": { node: "./lib/crypto-node.js", default: "./lib/crypto-browser.js" },
        "#helper": "helper",
      },
    }),
    "/app/node_modules/jwt/lib/index.js": "",
    "/app/node_modules/jwt/lib/crypto-node.js": "",
    "/app/node_modules/jwt/lib/crypto-browser.js": "",
    "/app/node_modules/helper/package.json": json({
      name: "helper",
      version: "1.1.0",
      main: "helper.js",
    }),
    "/app/node_modules/helper/helper.js": "",
  });

  test("an import edge takes the first of browser, solid, module, import, default in exports key order", async () => {
    expect(await resolveImport(files, "cond", "/app/src", "import")).toEqual({
      kind: "file",
      path: "/app/node_modules/cond/solid.jsx",
      package: { name: "cond", version: "1.0.0", root: "/app/node_modules/cond" },
    });
    expect(await resolveImport(files, "cond/feature", "/app/src", "import")).toMatchObject({
      kind: "file",
      path: "/app/node_modules/cond/feature-browser.js",
    });
  });

  test("resolutions sharing a manifest memo parse each package.json once, with the same results", async () => {
    const reads = new Map<string, number>();
    const counted = {
      ...files,
      stat: files.stat.bind(files),
      realpath: files.realpath.bind(files),
      list: files.list.bind(files),
      readFile: (path: string) => {
        reads.set(path, (reads.get(path) ?? 0) + 1);
        return files.readFile(path);
      },
    };
    const edges = [
      ["cond", "import"],
      ["cond/feature", "import"],
      ["cond", "require"],
      ["jwt", "import"],
      ["#helper", "import"],
    ] as const;
    const manifests = new Map();
    for (const [specifier, kind] of edges) {
      const from = specifier.startsWith("#") ? "/app/node_modules/jwt/lib" : "/app/src";
      expect(await resolveImport(counted, specifier, from, kind, manifests)).toEqual(
        await resolveImport(files, specifier, from, kind),
      );
    }
    expect(
      [...reads]
        .filter(([path]) => path.endsWith("/package.json"))
        .every(([, count]) => count === 1),
    ).toBe(true);
    expect(reads.get("/app/node_modules/cond/package.json")).toBe(1);
  });

  test("a require edge takes browser, require, default", async () => {
    expect(await resolveImport(files, "cond", "/app/src", "require")).toMatchObject({
      kind: "file",
      path: "/app/node_modules/cond/main.cjs",
    });
    expect(await resolveImport(files, "cond/feature", "/app/src", "require")).toMatchObject({
      kind: "file",
      path: "/app/node_modules/cond/feature-browser.js",
    });
  });

  test("a Worker condition set matches in the package's key order, and the browser field applies only when asked", async () => {
    const worker = memoryFileStore({
      "/app/package.json": json({ name: "app", private: true }),
      "/app/node_modules/ui/package.json": json({
        name: "ui",
        version: "1.0.0",
        exports: {
          ".": { workerd: "./server.js", browser: "./index.js", import: "./index.js" },
          "./first": { browser: "./index.js", workerd: "./server.js" },
          "./solid": { solid: "./solid.jsx", default: "./plain.js" },
        },
      }),
      "/app/node_modules/ui/index.js": "",
      "/app/node_modules/ui/server.js": "",
      "/app/node_modules/ui/solid.jsx": "",
      "/app/node_modules/ui/plain.js": "",
      "/app/node_modules/legacy/package.json": json({
        name: "legacy",
        version: "1.0.0",
        browser: { "./main.js": "./browser.js" },
        module: "./main.js",
      }),
      "/app/node_modules/legacy/main.js": "",
      "/app/node_modules/legacy/browser.js": "",
    });
    const conditions = WORKER_IMPORT_CONDITIONS;
    const at = async (specifier: string, set?: readonly string[], browserField?: boolean) =>
      (await resolveImport(
        worker,
        specifier,
        "/app/src",
        "import",
        new Map(),
        set,
        browserField,
      )) as { path?: string };
    // `@cloudflare/vite-plugin`'s set holds `browser` too: the package's first matching key wins.
    expect(conditions).toEqual(
      expect.arrayContaining(["workerd", "worker", "module", "browser", "production", "solid"]),
    );
    expect((await at("ui", conditions, false)).path).toBe("/app/node_modules/ui/server.js");
    expect((await at("ui/first", conditions, false)).path).toBe("/app/node_modules/ui/index.js");
    expect((await at("ui")).path).toBe("/app/node_modules/ui/index.js");
    expect((await at("ui/solid", conditions, false)).path).toBe("/app/node_modules/ui/solid.jsx");
    // A server environment applies no `browser` field.
    expect((await at("legacy", conditions, false)).path).toBe("/app/node_modules/legacy/main.js");
    expect((await at("legacy", conditions)).path).toBe("/app/node_modules/legacy/browser.js");
    expect((await at("legacy")).path).toBe("/app/node_modules/legacy/browser.js");
  });

  test("an unexported subpath or a node-only export does not resolve", async () => {
    expect(await resolveImport(files, "cond/hidden.js", "/app/src", "import")).toMatchObject({
      kind: "failure",
      reason: "no-matching-export",
      specifier: "cond/hidden.js",
      package: { name: "cond", version: "1.0.0" },
    });
    expect(await resolveImport(files, "cond/only-node", "/app/src", "require")).toMatchObject({
      kind: "failure",
      reason: "no-matching-export",
    });
  });

  test("package imports resolve to a file of the package or to another package", async () => {
    expect(
      await resolveImport(files, "#crypto", "/app/node_modules/jwt/lib", "import"),
    ).toMatchObject({
      kind: "file",
      path: "/app/node_modules/jwt/lib/crypto-browser.js",
      package: { name: "jwt" },
    });
    expect(
      await resolveImport(files, "#helper", "/app/node_modules/jwt/lib", "import"),
    ).toMatchObject({
      kind: "file",
      path: "/app/node_modules/helper/helper.js",
      package: { name: "helper", version: "1.1.0" },
    });
    expect(
      await resolveImport(files, "#missing", "/app/node_modules/jwt/lib", "import"),
    ).toMatchObject({ kind: "failure", reason: "no-matching-export" });
  });

  test("a package resolves its own name through its exports", async () => {
    expect(await resolveImport(files, "jwt", "/app/node_modules/jwt/lib", "import")).toMatchObject({
      kind: "file",
      path: "/app/node_modules/jwt/lib/index.js",
    });
  });
});

describe("browser field", () => {
  // The original regression: without the object form, axios bundles its Node http adapter.
  const files = memoryFileStore({
    "/app/node_modules/axios/package.json": json({
      name: "axios",
      version: "1.12.2",
      type: "module",
      main: "index.js",
      exports: {
        ".": {
          browser: { require: "./dist/browser/axios.cjs", default: "./index.js" },
          default: { require: "./dist/node/axios.cjs", default: "./index.js" },
        },
      },
      browser: {
        "./lib/adapters/http.js": "./lib/helpers/null.js",
        "./lib/platform/node/index.js": "./lib/platform/browser/index.js",
        "./lib/platform/node/classes/FormData.js": "./lib/helpers/null.js",
      },
    }),
    "/app/node_modules/axios/index.js": "",
    "/app/node_modules/axios/dist/browser/axios.cjs": "",
    "/app/node_modules/axios/dist/node/axios.cjs": "",
    "/app/node_modules/axios/lib/adapters/http.js": "",
    "/app/node_modules/axios/lib/adapters/xhr.js": "",
    "/app/node_modules/axios/lib/helpers/null.js": "",
    "/app/node_modules/axios/lib/platform/node/index.js": "",
    "/app/node_modules/axios/lib/platform/browser/index.js": "",
    "/app/node_modules/uses-fs/package.json": json({
      name: "uses-fs",
      version: "0.1.0",
      main: "./lib/index.js",
      browser: { fs: false, "./lib/node.js": false, path: "path-browserify" },
    }),
    "/app/node_modules/uses-fs/lib/index.js": "",
    "/app/node_modules/uses-fs/lib/node.js": "",
    "/app/node_modules/path-browserify/package.json": json({
      name: "path-browserify",
      version: "1.0.1",
      main: "index.js",
    }),
    "/app/node_modules/path-browserify/index.js": "",
    "/app/node_modules/swap/package.json": json({
      name: "swap",
      version: "2.0.0",
      main: "./node.js",
      browser: "./browser.js",
    }),
    "/app/node_modules/swap/node.js": "",
    "/app/node_modules/swap/browser.js": "",
    "/app/node_modules/nest/package.json": json({
      name: "nest",
      version: "1.0.0",
      main: "./index.js",
      browser: { "./lib/x": "./lib/x-browser.js" },
    }),
    "/app/node_modules/nest/index.js": "",
    "/app/node_modules/nest/lib/x/index.js": "",
    "/app/node_modules/nest/lib/x-browser.js": "",
    "/app/node_modules/nest/sub/package.json": json({
      main: "./node.js",
      browser: { "./node.js": "./b.js" },
    }),
    "/app/node_modules/nest/sub/node.js": "",
    "/app/node_modules/nest/sub/b.js": "",
  });
  const axios = { name: "axios", version: "1.12.2", root: "/app/node_modules/axios" };

  test("the object form replaces axios's Node adapter and platform files", async () => {
    expect(await resolveImport(files, "axios", "/app/src", "import")).toEqual({
      kind: "file",
      path: "/app/node_modules/axios/index.js",
      package: axios,
    });
    expect(await resolveImport(files, "axios", "/app/src", "require")).toEqual({
      kind: "file",
      path: "/app/node_modules/axios/dist/browser/axios.cjs",
      package: axios,
    });
    expect(
      await resolveImport(files, "./http.js", "/app/node_modules/axios/lib/adapters", "import"),
    ).toEqual({
      kind: "file",
      path: "/app/node_modules/axios/lib/helpers/null.js",
      package: axios,
    });
    expect(
      await resolveImport(
        files,
        "./node/index.js",
        "/app/node_modules/axios/lib/platform",
        "import",
      ),
    ).toEqual({
      kind: "file",
      path: "/app/node_modules/axios/lib/platform/browser/index.js",
      package: axios,
    });
    expect(
      await resolveImport(files, "./xhr.js", "/app/node_modules/axios/lib/adapters", "import"),
    ).toEqual({
      kind: "file",
      path: "/app/node_modules/axios/lib/adapters/xhr.js",
      package: axios,
    });
  });

  test("false maps a module or a file to the empty module; a bare value names another package", async () => {
    const usesFs = { name: "uses-fs", version: "0.1.0", root: "/app/node_modules/uses-fs" };
    expect(await resolveImport(files, "fs", "/app/node_modules/uses-fs/lib", "require")).toEqual({
      kind: "empty",
      package: usesFs,
    });
    expect(
      await resolveImport(files, "./node", "/app/node_modules/uses-fs/lib", "require"),
    ).toEqual({ kind: "empty", package: usesFs });
    expect(
      await resolveImport(files, "path", "/app/node_modules/uses-fs/lib", "require"),
    ).toMatchObject({
      kind: "file",
      path: "/app/node_modules/path-browserify/index.js",
      package: { name: "path-browserify" },
    });
  });

  test("a key matches the import path before probing, so a directory key replaces the directory", async () => {
    const replaced = {
      kind: "file",
      path: "/app/node_modules/nest/lib/x-browser.js",
      package: { name: "nest", version: "1.0.0", root: "/app/node_modules/nest" },
    };
    expect(await resolveImport(files, "./lib/x", "/app/node_modules/nest", "require")).toEqual(
      replaced,
    );
    expect(await resolveImport(files, "nest/lib/x", "/app/src", "import")).toEqual(replaced);
  });

  test("a nested package.json's browser object governs its directory; the package stays the root", async () => {
    const replaced = {
      kind: "file",
      path: "/app/node_modules/nest/sub/b.js",
      package: { name: "nest", version: "1.0.0", root: "/app/node_modules/nest" },
    };
    expect(await resolveImport(files, "nest/sub", "/app/src", "import")).toEqual(replaced);
    expect(await resolveImport(files, "./node.js", "/app/node_modules/nest/sub", "import")).toEqual(
      replaced,
    );
  });

  test("the string form replaces the main entry", async () => {
    expect(await resolveImport(files, "swap", "/app/src", "require")).toMatchObject({
      kind: "file",
      path: "/app/node_modules/swap/browser.js",
    });
  });

  test("a builtin without a replacement or an installed package of its name is refused", async () => {
    expect(await resolveImport(files, "fs", "/app/src", "import")).toMatchObject({
      kind: "failure",
      reason: "builtin",
    });
    expect(
      await resolveImport(files, "node:fs", "/app/node_modules/uses-fs/lib", "import"),
    ).toMatchObject({ kind: "failure", reason: "builtin" });
    expect(await resolveImport(files, "missing-package", "/app/src", "import")).toMatchObject({
      kind: "failure",
      reason: "not-found",
    });
  });
});

describe("node_modules layouts", () => {
  test("a nested copy shadows the top-level version for its dependent", async () => {
    const files = memoryFileStore({
      "/app/node_modules/ms/package.json": json({ name: "ms", version: "2.1.3", main: "./index" }),
      "/app/node_modules/ms/index.js": "",
      "/app/node_modules/debug/package.json": json({
        name: "debug",
        version: "2.6.9",
        main: "./src/index.js",
      }),
      "/app/node_modules/debug/src/index.js": "",
      "/app/node_modules/debug/node_modules/ms/package.json": json({
        name: "ms",
        version: "2.0.0",
        main: "./index",
      }),
      "/app/node_modules/debug/node_modules/ms/index.js": "",
    });
    expect(await resolveImport(files, "ms", "/app/node_modules/debug/src", "require")).toEqual({
      kind: "file",
      path: "/app/node_modules/debug/node_modules/ms/index.js",
      package: { name: "ms", version: "2.0.0", root: "/app/node_modules/debug/node_modules/ms" },
    });
    expect(await resolveImport(files, "ms", "/app/src", "import")).toMatchObject({
      kind: "file",
      path: "/app/node_modules/ms/index.js",
      package: { version: "2.1.3" },
    });
  });

  test("pnpm links resolve to the real directory, whose siblings answer its dependencies", async () => {
    const store = "/proj/node_modules/.pnpm";
    const files = memoryFileStore({
      "/proj/package.json": json({ name: "proj", private: true }),
      "/proj/node_modules/foo": { link: ".pnpm/foo@1.0.0/node_modules/foo" },
      "/proj/node_modules/bar": { link: ".pnpm/bar@1.0.0/node_modules/bar" },
      [`${store}/foo@1.0.0/node_modules/foo/package.json`]: json({
        name: "foo",
        version: "1.0.0",
        main: "index.js",
      }),
      [`${store}/foo@1.0.0/node_modules/foo/index.js`]: "",
      [`${store}/foo@1.0.0/node_modules/bar`]: { link: "../../bar@2.0.0/node_modules/bar" },
      [`${store}/bar@1.0.0/node_modules/bar/package.json`]: json({
        name: "bar",
        version: "1.0.0",
        main: "lib/main.js",
      }),
      [`${store}/bar@1.0.0/node_modules/bar/lib/main.js`]: "",
      [`${store}/bar@2.0.0/node_modules/bar/package.json`]: json({
        name: "bar",
        version: "2.0.0",
        main: "lib/main.js",
      }),
      [`${store}/bar@2.0.0/node_modules/bar/lib/main.js`]: "",
    });
    const foo = await resolveImport(files, "foo", "/proj/src", "import");
    expect(foo).toEqual({
      kind: "file",
      path: `${store}/foo@1.0.0/node_modules/foo/index.js`,
      package: { name: "foo", version: "1.0.0", root: `${store}/foo@1.0.0/node_modules/foo` },
    });
    expect(
      await resolveImport(files, "bar", `${store}/foo@1.0.0/node_modules/foo`, "import"),
    ).toMatchObject({
      kind: "file",
      path: `${store}/bar@2.0.0/node_modules/bar/lib/main.js`,
      package: { version: "2.0.0" },
    });
    expect(await resolveImport(files, "bar", "/proj/src", "import")).toMatchObject({
      package: { version: "1.0.0" },
    });
  });

  test("relative paths, package subpaths and main fields probe extensions and index files", async () => {
    const files = memoryFileStore({
      "/app/src/util.js": "",
      "/app/src/data.json": "{}",
      "/app/src/dir/index.js": "",
      "/app/node_modules/legacy/package.json": json({
        name: "legacy",
        version: "1.0.0",
        module: "./esm",
        main: "lib",
      }),
      "/app/node_modules/legacy/esm.mjs": "",
      "/app/node_modules/legacy/lib/index.js": "",
      "/app/node_modules/legacy/locale/package.json": json({ main: "./main.cjs" }),
      "/app/node_modules/legacy/locale/main.cjs": "",
      "/app/node_modules/legacy/other.js": "",
      "/app/node_modules/broken/package.json": "{",
    });
    const at = (specifier: string, kind: "import" | "require" = "import") =>
      resolveImport(files, specifier, "/app/src", kind);
    expect(await at("./util")).toEqual({
      kind: "file",
      path: "/app/src/util.js",
      package: undefined,
    });
    expect(await at("./data")).toMatchObject({ path: "/app/src/data.json" });
    expect(await at("./dir")).toMatchObject({ path: "/app/src/dir/index.js" });
    expect(await at("/app/src/dir/")).toMatchObject({ path: "/app/src/dir/index.js" });
    expect(await at("legacy")).toMatchObject({ path: "/app/node_modules/legacy/esm.mjs" });
    expect(await at("legacy", "require")).toMatchObject({
      path: "/app/node_modules/legacy/lib/index.js",
    });
    expect(await at("legacy/locale")).toMatchObject({
      path: "/app/node_modules/legacy/locale/main.cjs",
      package: { name: "legacy" },
    });
    expect(await at("legacy/other")).toMatchObject({ path: "/app/node_modules/legacy/other.js" });
    expect(await at("./absent")).toMatchObject({ kind: "failure", reason: "not-found" });
    expect(await at("broken")).toMatchObject({ kind: "failure", reason: "invalid-package-json" });
  });

  test("`.jsx` is probed after the other extensions, for a path and for its index", async () => {
    // Lucide's `solid` source imports `../Icon` for `Icon.jsx`.
    const files = memoryFileStore({
      "/app/node_modules/icons/package.json": json({ name: "icons", version: "1.0.0" }),
      "/app/node_modules/icons/source/Icon.jsx": "",
      "/app/node_modules/icons/source/bell/index.jsx": "",
      "/app/node_modules/icons/source/both.js": "",
      "/app/node_modules/icons/source/both.jsx": "",
    });
    const at = (specifier: string, from = "/app/src") =>
      resolveImport(files, specifier, from, "import");
    expect(await at("../Icon", "/app/node_modules/icons/source/bell")).toEqual({
      kind: "file",
      path: "/app/node_modules/icons/source/Icon.jsx",
      package: { name: "icons", version: "1.0.0", root: "/app/node_modules/icons" },
    });
    expect(await at("./bell", "/app/node_modules/icons/source")).toMatchObject({
      path: "/app/node_modules/icons/source/bell/index.jsx",
    });
    expect(await at("./both", "/app/node_modules/icons/source")).toMatchObject({
      path: "/app/node_modules/icons/source/both.js",
    });
  });
});

describe("file stores", () => {
  test("the memory store reports links as entries, writes under existing parents and removes trees", async () => {
    const files = memoryFileStore({ "/a/real/x.txt": "x", "/a/link": { link: "real" } });
    expect(await files.list("/a")).toEqual(
      expect.arrayContaining([
        { name: "real", kind: "directory" },
        { name: "link", kind: "symlink" },
      ]),
    );
    expect(await files.stat("/a/link/x.txt")).toEqual({ kind: "file", size: 1 });
    expect(await files.realpath("/a/link/x.txt")).toBe("/a/real/x.txt");
    await expect(files.writeFile("/a/none/y.txt", new Uint8Array())).rejects.toMatchObject({
      code: "ENOENT",
    });
    await files.mkdir("/a/new/deep");
    await files.writeFile("/a/new/deep/y.txt", new TextEncoder().encode("y"));
    expect(await readText(files, "/a/new/deep/y.txt")).toBe("y");
    await files.remove("/a/link");
    expect(await files.stat("/a/real/x.txt")).toEqual({ kind: "file", size: 1 });
    await files.remove("/a/new");
    expect(await files.stat("/a/new/deep/y.txt")).toBeUndefined();
  });

  describe("disk", () => {
    let root: string | undefined;
    afterAll(async () => {
      if (root !== undefined) await rm(root, { recursive: true, force: true });
    });

    test("resolves through a pnpm link on disk and writes through the same interface", async () => {
      root = await realpath(await mkdtemp(join(tmpdir(), "karst-resolver-")));
      const real = join(root, "node_modules/.pnpm/foo@1.0.0/node_modules/foo");
      await mkdir(real, { recursive: true });
      await writeFile(
        join(real, "package.json"),
        json({ name: "foo", version: "1.0.0", exports: { ".": { import: "./esm.js" } } }),
      );
      await writeFile(join(real, "esm.js"), "");
      await symlink(".pnpm/foo@1.0.0/node_modules/foo", join(root, "node_modules/foo"));
      const files = diskFileStore();
      expect(await resolveImport(files, "foo", join(root, "src"), "import")).toEqual({
        kind: "file",
        path: join(real, "esm.js"),
        package: { name: "foo", version: "1.0.0", root: real },
      });
      expect(await files.list(join(root, "node_modules"))).toEqual(
        expect.arrayContaining([{ name: "foo", kind: "symlink" }]),
      );
      await files.mkdir(join(root, "out/a"));
      await files.writeFile(join(root, "out/a/b.txt"), new TextEncoder().encode("b"));
      expect(await files.stat(join(root, "out/a/b.txt"))).toEqual({ kind: "file", size: 1 });
      await files.remove(join(root, "out"));
      expect(await files.stat(join(root, "out"))).toBeUndefined();
    });
  });
});
