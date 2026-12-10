import { constants } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { captureProjectWorkspace, openProjectSourceStores } from "../src/bootstrap.js";
import { validateProjectRoot } from "../src/project-root.js";
import { acknowledgeUpgradedProjectSource } from "../src/project-upgrade-source.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function projectWithSources(sources: Readonly<Record<string, string>>) {
  const root = await mkdtemp(join(tmpdir(), "karst-bootstrap-source-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    }),
  );
  for (const [path, source] of Object.entries(sources)) {
    await writeFile(join(root, path), source);
  }
  return validateProjectRoot(root, fs);
}

const mixedSources = {
  "src/app.tsx":
    'import { labelOf } from "./helper";\nexport default function App() { return <main>{labelOf("Hello")}</main>; }\n',
  "src/helper.ts": "export function labelOf(id: string): string { return id; }\n",
  "src/schema.ts": 'export const Todo = entity("todo", { title: t.string });\n',
  "src/ops.server.ts":
    '"use server";\nimport { labelOf } from "./helper";\nexport function greeting(name: string) { return labelOf(name); }\n',
  "src/App.css": "main { color: blue; }\n",
};

test("captures .ts schema, server and helper modules beside .tsx and CSS with exact bytes", async () => {
  const project = await projectWithSources(mixedSources);
  const stores = await openProjectSourceStores(project);
  try {
    const capture = await captureProjectWorkspace(project, stores);
    expect(capture.source.files).toEqual(
      Object.entries(mixedSources)
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([path, source]) => ({
          path,
          kind: path.endsWith(".css") ? "stylesheet" : "module",
          bytes: new TextEncoder().encode(source),
        })),
    );
    for (const file of capture.revision.sources) {
      expect(file.bytes).toEqual(
        new Uint8Array(await readFile(join(project.root, file.canonicalPath))),
      );
    }
    expect(capture.revision.revision).toBe(2);
    expect(capture.work.filesystem.sourceFilesRead).toBeGreaterThan(0);
  } finally {
    await stores.close();
  }
});

test("captures root package files and vendored files as exact dependency files beside the authored source", async () => {
  const project = await projectWithSources({ "src/app.tsx": mixedSources["src/app.tsx"] });
  const manifest = '\uFEFF{\r\n  "dependencies": { "karst": "1.0.0" }\r\n}';
  await writeFile(join(project.root, "package.json"), manifest);
  await writeFile(join(project.root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await mkdir(join(project.root, ".karst/vendor/deno.land"), { recursive: true });
  await writeFile(join(project.root, ".karst/vendor/lock.json"), "{}\n");
  await writeFile(
    join(project.root, ".karst/vendor/deno.land/path.ts"),
    "export const sep = '/';\n",
  );
  const stores = await openProjectSourceStores(project);
  try {
    const capture = await captureProjectWorkspace(project, stores);
    expect(capture.source.files.map((file) => file.path)).toEqual(["src/app.tsx"]);
    expect(capture.source.dependencies).toEqual(
      [
        [".karst/vendor/deno.land/path.ts", "export const sep = '/';\n"],
        [".karst/vendor/lock.json", "{}\n"],
        ["package.json", manifest],
        ["pnpm-lock.yaml", "lockfileVersion: '9.0'\n"],
      ].map(([path, text]) => ({
        path,
        kind: "dependency",
        bytes: new TextEncoder().encode(text),
      })),
    );
    // A non-regular dependency entry refuses with the coded dependency-file failure naming its path.
    await fs.symlink(
      join(project.root, "package.json"),
      join(project.root, ".karst/vendor/linked.js"),
    );
    await expect(captureProjectWorkspace(project, stores)).rejects.toMatchObject({
      code: "KST_DEPENDENCY_FILE_UNUSABLE",
      repair: {
        id: "fix-dependency-file",
        params: { file: ".karst/vendor/linked.js", reason: "not-regular" },
      },
    });
  } finally {
    await stores.close();
  }
});

test("refuses malformed UTF-8 source without changing its bytes", async () => {
  const project = await projectWithSources({ "src/app.tsx": mixedSources["src/app.tsx"] });
  const path = join(project.root, "src/bad.ts");
  const bytes = Uint8Array.of(0xc3, 0x28);
  await writeFile(path, bytes);
  const stores = await openProjectSourceStores(project);
  try {
    await expect(captureProjectWorkspace(project, stores)).rejects.toMatchObject({
      code: "KST_PROJECT_BOOTSTRAP_REFUSED",
      repair: { id: "fix-project-bootstrap", params: { reason: "capture-failed" } },
    });
    expect(new Uint8Array(await readFile(path))).toEqual(bytes);
  } finally {
    await stores.close();
  }
});

test("upgrade acknowledges a new head only for exact, still-current source and assets", async () => {
  const project = await projectWithSources(mixedSources);
  const stores = await openProjectSourceStores(project);
  const signal = new AbortController().signal;
  try {
    await writeFile(
      join(project.root, "public/logo.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const capture = await captureProjectWorkspace(project, stores);
    expect(capture.assets.assets).toHaveLength(1);
    const head = {
      sessionId: "upgrade",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(32)}` as const,
    };
    const accepted = { head, source: capture.source, assets: capture.assets };
    await acknowledgeUpgradedProjectSource(stores, capture, accepted, signal);
    const previous = await stores.acknowledgements.load(capture.revision.ref.attachmentId);
    expect(previous?.head).toEqual(head);
    const nextHead = { ...head, seq: 1 };
    await acknowledgeUpgradedProjectSource(
      stores,
      capture,
      { ...accepted, head: nextHead },
      signal,
    );
    const next = await stores.acknowledgements.load(capture.revision.ref.attachmentId);
    expect(next).toMatchObject({
      head: nextHead,
      sources: previous!.sources,
      assets: previous!.assets,
    });
    await expect(
      acknowledgeUpgradedProjectSource(
        stores,
        capture,
        {
          ...accepted,
          assets: { revision: 1, assets: [] },
        },
        signal,
      ),
    ).rejects.toThrow("workspace differs");
    await writeFile(join(project.root, "src/app.tsx"), "// newer user edit\n");
    await expect(
      acknowledgeUpgradedProjectSource(
        stores,
        capture,
        {
          ...accepted,
          head: { ...head, seq: 2 },
        },
        signal,
      ),
    ).rejects.toThrow("workspace changed");
    expect(await stores.acknowledgements.load(capture.revision.ref.attachmentId)).toEqual(next);
    expect(await readFile(join(project.root, "src/app.tsx"), "utf8")).toBe("// newer user edit\n");
  } finally {
    await stores.close();
  }
});

test("selected directory port covers attachment, blob, and acknowledgement publications", async () => {
  const project = await projectWithSources({ "src/app.tsx": mixedSources["src/app.tsx"] });
  const opened: string[] = [];
  const stores = await openProjectSourceStores(project, {
    async openPath(path, flags) {
      expect(flags & constants.O_DIRECTORY).not.toBe(0);
      expect(flags & constants.O_NOFOLLOW).not.toBe(0);
      opened.push(path);
      return fs.open(path, flags);
    },
  });
  try {
    const capture = await captureProjectWorkspace(project, stores);
    const head = {
      sessionId: "selected-port",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(32)}` as const,
    };
    await acknowledgeUpgradedProjectSource(
      stores,
      capture,
      {
        head,
        source: capture.source,
        assets: capture.assets,
      },
      new AbortController().signal,
    );
    expect(new Set(opened)).toEqual(
      new Set([
        join(project.karstDirectory, "state/source/attachments"),
        join(project.karstDirectory, "state/source/source-blobs"),
        join(project.karstDirectory, "state/source/project-content-acknowledgements"),
      ]),
    );
    expect((await stores.acknowledgements.load(capture.revision.ref.attachmentId))?.head).toEqual(
      head,
    );
  } finally {
    await stores.close();
  }
});

test("captures exact assets with source while excluding declaration and CSS module inputs", async () => {
  const project = await projectWithSources({
    "src/app.tsx": mixedSources["src/app.tsx"],
    "src/types.d.ts": "export declare const typeOnly: string;\n",
    "src/App.module.css": ".local { color: red; }\n",
  });
  const stores = await openProjectSourceStores(project);
  const png = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await writeFile(join(project.root, "public/icon.png"), png);
  try {
    const capture = await captureProjectWorkspace(project, stores);
    expect(capture.source.files.map((file) => file.path)).toEqual(["src/app.tsx"]);
    expect(capture.assets.assets).toEqual([
      {
        path: "public/icon.png",
        bytes: new Uint8Array(await readFile(join(project.root, "public/icon.png"))),
      },
    ]);
    expect(capture.revision.assets[0]?.path).toBe("public/icon.png");
    expect(capture.work.filesystem.assetFilesRead).toBeGreaterThan(0);
    expect(
      (await stores.snapshotter.verifyCurrent(capture.revision, new AbortController().signal))
        .outcome.kind,
    ).toBe("current");
    await rm(join(project.root, "public/icon.png"));
    expect(
      (await stores.snapshotter.verifyCurrent(capture.revision, new AbortController().signal))
        .outcome.kind,
    ).toBe("changed");
  } finally {
    await stores.close();
  }
});
