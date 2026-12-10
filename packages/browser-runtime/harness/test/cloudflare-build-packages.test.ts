// The Cloudflare tab build's packages (`docs/specs/browser-runtime.md#deploy`): T7's
// app resolves for the browser and for the Worker from the tree's runtime archive, the image's
// `export` group, the project's installed packages and the image's own packages, read as the guest
// holds the image (boot files on disk, late files only in their packs), and a package no source
// holds refuses with a code naming it. The build reads `solid-js`, `@solidjs/web` and
// `@solidjs/router` as the image holds them, with Karst's patches, at the lockfile's versions. In Chrome, the
// release's build Worker builds the app in the guest on the image's compilers.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";

import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

import { diskFileStore } from "../../../dependencies/src/files-node.js";
import { fileError, memoryFileStore, type FileStore } from "../../../dependencies/src/files.js";
import { parseLockfile } from "../../../dependencies/src/lockfile.js";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";

import { readBrowserLateImageFiles } from "../../../project-service/src/browser-late-image.js";
import {
  graphPlugin,
  type BuildTarget,
  type RefusalSink,
} from "../../../project-service/src/cloudflare/build/bundle.js";
import {
  installedPackages,
  layeredFiles,
  packageView,
  treeArchives,
  type PackageSource,
} from "../../../project-service/src/cloudflare/build/packages.js";
import { CloudflareDeployError } from "../../../project-service/src/cloudflare/deploy-error.js";
import { headerTable } from "../../src/headers.js";
import { openHarness } from "../src/harness.js";
import {
  ensureImage,
  EXPORT_PACKAGES_IMAGE_DIRECTORY,
  RUNTIME_ARCHIVE_IMAGE_PATH,
} from "../../src/image.js";

const APP = join(import.meta.dirname, "fixtures/cloudflare-t7-app");
/** The fixture's deploy facts, as the accepted revision it stands for would give them. */
const T7_FACTS = {
  ssr: true,
  pages: [
    ["src/routes/index.tsx", "/"],
    ["src/routes/about.tsx", "/about"],
    ["src/routes/items/[id].tsx", "/items/:id"],
  ].map(([file, path]) => ({
    file,
    manifestPath: path,
    id: path,
    path,
    parent: null,
    config: false,
  })),
  serverModules: ["src/operations.ts", "src/routes/index.tsx"],
  publicEnvironment: {},
  styleAssets: {},
};
/** How long the guest program idles after its build, so the host samples memory after it. */
const AFTER_MS = 4_000;
const PATCHES = join(import.meta.dirname, "../../../../patches");
/** The packages the image holds with Karst's patches, which the build bundles as the image holds them. */
const PATCHED = ["solid-js", "@solidjs/web", "@solidjs/router"] as const;
const IMAGE_ROOT = "/image";

/** The image as the guest holds it: boot files at `/image/<path>`, late files absent. */
function guestImage(tree: string, late: ReadonlySet<string>): FileStore {
  const disk = diskFileStore();
  const hidden = (path: string) => late.has(path.slice(IMAGE_ROOT.length + 1));
  const onDisk = (path: string) => join(tree, path.slice(IMAGE_ROOT.length + 1));
  return {
    stat: async (path) => (hidden(path) ? undefined : disk.stat(onDisk(path))),
    realpath: async (path) => {
      if (hidden(path)) throw fileError("ENOENT", "realpath", path);
      return `${IMAGE_ROOT}/${relative(tree, await disk.realpath(onDisk(path)))}`;
    },
    readFile: async (path) => {
      if (hidden(path)) throw fileError("ENOENT", "open", path);
      return disk.readFile(onDisk(path));
    },
    list: (path) => disk.list(onDisk(path)),
    writeFile: () => Promise.reject(fileError("EROFS", "open", "")),
    mkdir: () => Promise.reject(fileError("EROFS", "mkdir", "")),
    remove: () => Promise.reject(fileError("EROFS", "unlink", "")),
  };
}

async function appFiles(dir = APP, prefix = ""): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory())
      for (const [inner, bytes] of await appFiles(join(dir, entry.name), `${path}/`))
        files.set(inner, bytes);
    else files.set(path, await readFile(join(dir, entry.name)));
  }
  return files;
}

const encoder = new TextEncoder();

/**
 * The export's lockfile as the exporter writes it: the image starter's lock with the packages the
 * export adds (the router's `filesystem-routing`, and its `radix3`) at the image's pinned versions.
 */
function exportLock(
  starterLock: Record<string, any>,
  pins: Record<string, { version: string; url: string; integrity: string }>,
) {
  const packages = { ...starterLock.packages };
  const root = packages[""];
  packages[""] = {
    ...root,
    dependencies: {
      ...root.dependencies,
      "filesystem-routing": pins["filesystem-routing"]!.version,
    },
  };
  packages["node_modules/filesystem-routing"] = {
    version: pins["filesystem-routing"]!.version,
    resolved: pins["filesystem-routing"]!.url,
    integrity: pins["filesystem-routing"]!.integrity,
    dependencies: { radix3: pins.radix3!.version },
  };
  packages["node_modules/radix3"] = {
    version: pins.radix3!.version,
    resolved: pins.radix3!.url,
    integrity: pins.radix3!.integrity,
  };
  return { ...starterLock, packages };
}

describe("the Cloudflare tab build's packages", () => {
  let tree: Map<string, Uint8Array>;
  let lock: NonNullable<ReturnType<typeof parseLockfile>>;
  let sources: Record<"tree" | "export" | "project" | "image", PackageSource>;
  let pins: Record<string, { version: string; url: string; integrity: string }>;
  let imageDir: string;

  beforeAll(async () => {
    const image = await ensureImage();
    imageDir = image.dir;
    // The late packs' paths: the guest has none of them on disk.
    const late = new Set<string>();
    for (const pack of image.boot.packs.filter((candidate) => candidate.late !== undefined)) {
      const content = zstdDecompressSync(await readFile(join(image.dir, pack.path)));
      const length = content.readUInt32LE(0);
      for (const entry of JSON.parse(content.subarray(4, 4 + length).toString("utf8")) as {
        paths: string[];
      }[])
        for (const path of entry.paths) late.add(path);
    }
    const guest = guestImage(image.dir, late);
    const profile = {
      imageVersion: image.boot.version,
      authority: { timeouts: { probeMs: 30_000 } },
      packs: image.boot.packs,
    } as unknown as BrowserRuntimeProfile;
    const host = {
      fetchPack: async (path: string) => zstdDecompressSync(await readFile(join(image.dir, path))),
    };
    const archive = (
      await readBrowserLateImageFiles(profile, "export", "karst/runtime", { host })
    ).get(RUNTIME_ARCHIVE_IMAGE_PATH);
    expect(archive, "the runtime archive is in the export group").toBeDefined();
    const exportGroup = await readBrowserLateImageFiles(
      profile,
      "export",
      EXPORT_PACKAGES_IMAGE_DIRECTORY,
      { host },
    );
    expect(exportGroup.size).toBeGreaterThan(0);

    const starterLock = JSON.parse(
      await readFile(join(image.dir, "starter/package-lock.json"), "utf8"),
    );
    pins = image.boot.pins.export as typeof pins;
    const packageLock = encoder.encode(JSON.stringify(exportLock(starterLock, pins)));
    tree = await appFiles();
    tree.set("package-lock.json", packageLock);
    tree.set(".karst-release/karst.tgz", archive!);
    lock = parseLockfile({ "package-lock.json": packageLock })!;
    sources = {
      tree: treeArchives(tree),
      export: installedPackages(
        layeredFiles(
          memoryFileStore(
            Object.fromEntries(
              [...exportGroup].map(([path, bytes]) => [`${IMAGE_ROOT}/${path}`, bytes]),
            ),
          ),
          guest,
        ),
        `${IMAGE_ROOT}/${EXPORT_PACKAGES_IMAGE_DIRECTORY}`,
      ),
      // The project's installed packages: the guest's `/workspace/node_modules` serves the image's starter install.
      project: installedPackages(guest, `${IMAGE_ROOT}/starter/node_modules`),
      image: installedPackages(guest, `${IMAGE_ROOT}/karst/node_modules`),
    };
  }, 900_000);

  /** Bundles T7's app for `target` from the view, recording which source served each package. */
  async function resolveApp(target: BuildTarget, use: readonly (keyof typeof sources)[]) {
    const served = new Map<string, string>();
    const view = packageView(
      tree,
      lock,
      use.map((label) => async (instance) => {
        const found = await sources[label](instance);
        if (found !== undefined) served.set(instance.name, label);
        return found;
      }),
    );
    const virtual = new Map<string, string>(
      target === "server"
        ? [
            [
              "virtual:solid-ssr-handler",
              'import "/build/karst/db.cloudflare.ts"; import "/build/karst/server-config.ts"; import "/build/karst/middleware.ts"; import "/build/karst/app.tsx"; import "@solidjs/web"; import "@solidjs/web/storage"; export default {};',
            ],
            [
              "virtual:file-routes",
              'import "/build/src/routes/index.tsx"; import "/build/src/routes/items/[id].tsx"; export const pageRoutes = [];',
            ],
          ]
        : [
            [
              "virtual:entry-client",
              'import "/build/karst/app.tsx"; import "@solidjs/web"; import "@solidjs/web/server-functions";',
            ],
            [
              "virtual:file-routes",
              'import "/build/src/routes/index.tsx"; import "/build/src/routes/about.tsx"; export const pageRoutes = [];',
            ],
          ],
    );
    const sink: RefusalSink = {};
    const result = await build({
      entryPoints: [target === "server" ? "/build/karst/worker.ts" : "virtual:entry-client"],
      bundle: true,
      write: false,
      format: "esm",
      platform: target === "server" ? "neutral" : "browser",
      jsx: "preserve",
      metafile: true,
      logLevel: "silent",
      plugins: [
        graphPlugin(
          {
            files: view,
            root: "/build",
            target,
            aliases: new Map([
              ["karst/db/schema", "/build/db/schema.ts"],
              ...(target === "server"
                ? [["karst/db/sqlite", "/build/karst/db.cloudflare.ts"] as const]
                : []),
            ]),
            virtual: (id) =>
              virtual.has(id)
                ? () => ({ contents: virtual.get(id)!, loader: "js" as const })
                : undefined,
            // Stylesheets are the CSS phase's; this resolves the module graph.
            load: async (_path, _text, loader) =>
              loader === "css" ? { contents: "", loader: "empty" } : undefined,
          },
          sink,
        ),
      ],
    }).catch((error: unknown) => {
      throw sink.first ?? error;
    });
    return { served, inputs: Object.keys(result.metafile.inputs) };
  }

  it.each(["client", "server"] as const)(
    "resolves T7's app for the %s from the image, its export group and the project's packages",
    async (target) => {
      const { served, inputs } = await resolveApp(target, ["tree", "export", "project", "image"]);
      expect(served.get("karst")).toBe("tree");
      for (const name of PATCHED) expect(served.get(name), name).toBe("project");
      expect(served.get("@solidjs/signals")).toBe("export");
      if (target === "server") {
        expect(served.get("filesystem-routing")).toBe("export");
        // The Worker reaches the runtime's D1 and Durable Object modules through its `workerd` condition.
        expect(inputs.some((path) => path.endsWith("/karst/dist/db/d1.js"))).toBe(true);
        expect(inputs.some((path) => path.endsWith("/karst/dist/catalog/server.js"))).toBe(true);
      } else {
        expect(inputs.some((path) => path.endsWith("/karst/dist/catalog/index.js"))).toBe(true);
      }
    },
    300_000,
  );

  it("reads solid-js, @solidjs/web and @solidjs/router as the image holds them, with Karst's patches, at the lockfile's versions", async () => {
    const view = packageView(tree, lock, [
      sources.tree,
      sources.export,
      sources.project,
      sources.image,
    ]);
    for (const name of PATCHED) {
      const locked = [...lock.instances.values()].filter((instance) => instance.name === name);
      expect(locked.length, name).toBe(1);
      const { version } = locked[0]!;
      expect(
        JSON.parse(
          new TextDecoder().decode(await view.readFile(`/build/node_modules/${name}/package.json`)),
        ).version,
        name,
      ).toBe(version);
      const imageCopy = (await sources.image(locked[0]!))!;
      expect(imageCopy, name).toBeDefined();
      // Every file Karst's patch changes reads as the image's patched copy.
      const patch = await readFile(
        join(PATCHES, `${name.replace("/", "__")}@${version}.patch`),
        "utf8",
      );
      const patched = [...patch.matchAll(/^diff --git a\/(\S+) /gmu)].map((match) => match[1]!);
      expect(patched.length, name).toBeGreaterThan(0);
      for (const path of patched)
        expect(
          Buffer.from(await view.readFile(`/build/node_modules/${name}/${path}`)).equals(
            Buffer.from(await imageCopy.files.readFile(`${imageCopy.dir}/${path}`)),
          ),
          `${name}/${path}`,
        ).toBe(true);
    }
  }, 300_000);

  it("builds T7's app in the guest's build Worker, on the image's compilers", async () => {
    // The build's memory: the rise in resident memory of the Chrome processes the harness starts.
    const chromes = async () => {
      const found = new Map<number, number>();
      for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/u.test(name)))
        try {
          const status = await readFile(`/proc/${pid}/status`, "utf8");
          if (!/^Name:\s*chrom/imu.test(status)) continue;
          found.set(Number(pid), Number(/^VmRSS:\s*(\d+)/mu.exec(status)?.[1] ?? 0) * 1024);
        } catch {
          // The process ended.
        }
      return found;
    };
    const before = new Set((await chromes()).keys());
    const harnessRss = async () =>
      [...(await chromes())].reduce((sum, [pid, rss]) => (before.has(pid) ? sum : sum + rss), 0);
    let version = "";
    const harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
      karstbox: () => ({ imageVersion: version }),
    });
    try {
      version = harness.boot!.version;
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
      const files: Record<string, string | { base64: string }> = {};
      const app = new Map(tree);
      // The fixture leaves out the fonts its stylesheet names; any bytes stand in for them.
      const fonts = new TextDecoder().decode(app.get("karst/fonts/dm-sans.css"));
      for (const [, font] of fonts.matchAll(/url\("?\.\/([^)"]+\.woff2)"?\)/gu))
        app.set(`karst/fonts/${font}`, encoder.encode("woff2"));
      // The preview's stylesheet, which the export carries and the build serves.
      app.set(
        ".karst-export/accepted.css",
        encoder.encode(".p-4{padding:calc(var(--spacing)*4)}\n"),
      );
      for (const [path, bytes] of app)
        files[`/workspace/app/${path}`] = { base64: Buffer.from(bytes).toString("base64") };
      // The program hands the tree to the release's build Worker as the deploy route does; the
      // project's packages are the image starter's install, as `/workspace/node_modules` serves it.
      // The release chunk that launches the build Worker, as the deploy route calls it: its
      // `new URL("./cloudflare-build-worker.js", import.meta.url)` resolves beside the chunk.
      const dist = join(imageDir, "karst/dist");
      let launcher: { chunk: string; name: string } | undefined;
      for (const name of await readdir(dist)) {
        if (!name.endsWith(".js")) continue;
        const text = await readFile(join(dist, name), "utf8");
        if (!text.includes("function buildCloudflareWorkerOffThread(")) continue;
        // The chunk's own export statement is its last.
        const exported = [...text.matchAll(/export\s*\{([^}]*)\}/gu)]
          .at(-1)?.[1]
          ?.split(",")
          .map((entry) => entry.trim().split(/\s+as\s+/u))
          .find(([local]) => local === "buildCloudflareWorkerOffThread");
        if (exported !== undefined) launcher = { chunk: name, name: exported.at(-1)! };
      }
      expect(launcher, "the release exports the build launcher from a chunk").toBeDefined();
      files["/workspace/main.mjs"] = `import { readdirSync, readFileSync } from "node:fs";
import { ${launcher!.name} as buildOffThread } from "/runtime/karst/dist/${launcher!.chunk}";
const tree = new Map();
const walk = (dir, prefix) => {
  for (const entry of readdirSync(dir, { withFileTypes: true }))
    if (entry.isDirectory()) walk(dir + "/" + entry.name, prefix + entry.name + "/");
    else tree.set(prefix + entry.name, new Uint8Array(readFileSync(dir + "/" + entry.name)));
};
walk("/workspace/app", "");
const started = performance.now();
let line;
try {
  const build = await buildOffThread(tree, {
    projectRoot: "/.browser-runtime/late-starter",
    facts: ${JSON.stringify(T7_FACTS)},
  });
  const files = (list) => list.map((file) => [file.path, file.bytes.length]);
  const clientJs = build.assets
    .filter((file) => file.path.endsWith(".js"))
    .map((file) => new TextDecoder().decode(file.bytes))
    .join(" ");
  line = {
    ms: Math.round(performance.now() - started),
    // The export's Lucide transform imports each named icon alone: no unused icon is bundled.
    icons: { used: clientJs.includes('"trash-2"'), unused: clientJs.includes('"a-arrow-down"') },
    worker: build.worker,
    modules: files(build.modules),
    assets: files(build.assets),
  };
} catch (error) {
  line = { code: error.code, message: error.message, repair: error.repair };
}
// The host samples resident memory after the build while the runtime idles.
await new Promise((resolve) => setTimeout(resolve, ${AFTER_MS}));
console.log("TAB_BUILD:" + JSON.stringify(line));
`;
      const idle = await harnessRss();
      const samples: [number, number][] = [];
      const sampler = setInterval(() => {
        void harnessRss().then((rss) => samples.push([performance.now(), rss]));
      }, 250);
      const run = (await harness.page.evaluate(
        `import('/host/native-modules-page.js').then((page) => page.run(${JSON.stringify({
          imageVersion: version,
          files,
          entry: "/workspace/main.mjs",
          env: {
            KARST_RUNTIME_PROFILE: "browser-runtime",
            KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
            KARST_RUNTIME_IMAGE_VERSION: version,
          },
          timeoutMs: 600_000,
        })}))`,
      )) as { stdout: string; stderr: string; exit: unknown };
      clearInterval(sampler);
      const ended = performance.now();
      const peak = Math.max(idle, ...samples.map(([, rss]) => rss));
      // After the build: the samples of the program's idle second before it exits.
      const settled = samples.filter(([at]) => at > ended - AFTER_MS + 1_000 && at < ended - 1_000);
      const after = settled.length === 0 ? Number.NaN : settled.at(-1)![1];
      const line = /^TAB_BUILD:(\{.*\})$/mu.exec(run.stdout);
      expect(line, `${JSON.stringify(run)}\n${harness.log.join("\n")}`).not.toBeNull();
      const result = JSON.parse(line![1]!) as {
        ms: number;
        icons: { used: boolean; unused: boolean };
        worker: { name: string };
        modules: [string, number][];
        assets: [string, number][];
      };
      console.log(
        `guest tab build: ${result.ms} ms; Chrome RSS ${Math.round(idle / 2 ** 20)} MB before, peak ${Math.round(peak / 2 ** 20)} MB, after ${Math.round(after / 2 ** 20)} MB`,
      );
      expect(result, line![1]).toMatchObject({ worker: { name: expect.any(String) } });
      expect(result.modules.map(([path]) => path)).toEqual(["server.js"]);
      expect(result.icons).toEqual({ used: true, unused: false });
      expect(result.assets.some(([path]) => /^assets\/accepted-\w+\.css$/u.test(path))).toBe(true);
    } finally {
      await harness.close();
    }
  }, 1_200_000);

  it("refuses a package no source holds, naming it", async () => {
    // Without the export group, `filesystem-routing` (the HTTP routes' matcher) is in no source.
    const refused = await resolveApp("server", ["tree", "project", "image"]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(CloudflareDeployError);
    expect(refused).toMatchObject({
      code: "KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE",
      repair: { params: { package: "filesystem-routing", version: "0.5.0" } },
    });
  }, 300_000);
});
