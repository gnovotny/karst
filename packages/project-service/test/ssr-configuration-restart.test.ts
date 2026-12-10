import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it } from "vitest";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  ownProjectBrowserSnapshotV1,
} from "@karst/browser-shell/project-browser-protocol";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";

let root: string | undefined;
let service: RunningNodeProjectService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

const islandApp = [
  'import { createSignal } from "solid-js";',
  "export function Counter() { const [count, setCount] = createSignal(0); return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }",
  "export default function App() { return <main><h1>Same project</h1><Counter /></main>; }",
  "",
].join("\n");

async function fixture(app: string, ssr: boolean, css?: string, environment?: string) {
  const directory = (root = await mkdtemp(join(tmpdir(), "karst-ssr-configuration-")));
  await mkdir(join(directory, "src"));
  await writeFile(join(directory, "src/app.tsx"), app);
  if (environment !== undefined) await writeFile(join(directory, ".env"), environment);
  if (css !== undefined) await writeFile(join(directory, "src/App.css"), css);
  await writeFile(
    join(directory, "src/notes.ts"),
    'import { collection } from "karst/db";\n' +
      'export const Note = collection("note", { value: { type: "text", required: true } });\n',
  );
  const configure = async (enabled: boolean) => {
    await writeFile(
      join(directory, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        // Exercise SSR configuration successors over a compiled rendering path.
        execution: { defaultExecutor: "esm" },
        authoring: { nativeFilesystem: true },
        delivery: { ssr: enabled },
      }),
    );
    return validateProjectRoot(directory, nodeProjectRootFileSystem);
  };
  const project = await configure(ssr);
  await installTestReleasePackages(directory);
  const installed = await installTestDependencies(directory);
  const dependencies = {
    ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
    projectDependencies: installed,
  };
  const browserPort = await reserveLoopbackPort();
  const start = async (enabled: boolean) => {
    service = await startNodeProjectService(
      await configure(enabled),
      { browserPort },
      dependencies,
    );
    return service;
  };
  const stop = async () => {
    await service!.close();
    service = undefined;
  };
  const document = async () => {
    const response = await fetch(service!.browserUrl);
    const html = await response.text();
    expect(response.status, html).toBe(200);
    const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
    const bootstrap = ownProjectBrowserBootstrapV1(JSON.parse(payload!));
    const snapshotResponse = await fetch(new URL(bootstrap.paths.snapshot, service!.browserUrl), {
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId },
    });
    expect(snapshotResponse.status).toBe(200);
    const snapshot = ownProjectBrowserSnapshotV1(await snapshotResponse.json());
    const revisionResponse = await fetch(
      new URL(snapshot.release.revision.path, service!.browserUrl),
      {
        headers: {
          [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId,
          [PROJECT_BROWSER_REVISION_HEADER]: snapshot.release.revision.digest,
          [PROJECT_BROWSER_PROJECT_HEADER]: snapshot.release.projectId,
          [PROJECT_BROWSER_VERSION_HEADER]: snapshot.release.versionId,
          [PROJECT_BROWSER_PUBLICATION_HEADER]: snapshot.release.publicationRef,
          [PROJECT_BROWSER_STYLESHEET_HEADER]: snapshot.release.stylesheet.digest,
        },
      },
    );
    expect(revisionResponse.status).toBe(200);
    const revision = await revisionResponse.json();
    return { html, bootstrap, snapshot, revision };
  };
  return { project, start, stop, document, browserPort };
}

// A Tailwind stylesheet rides along: each configuration readmission keeps its bytes and never
// reports a stylesheet failure (KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH).
const styledIslandApp = `import "./App.css";\n${islandApp.replace("<main>", '<main class="p-4">')}`;

// Public environment values: the document carries the launch's
// `PUBLIC_` names, the island's SSR renders the same values from the worker, and a computed read of
// a non-public name renders `undefined` although the worker's environment holds it.
const environmentApp = styledIslandApp
  .replace(
    "export function Counter",
    'const secretName = "KARST_SSR_SECRET";\nexport function Counter',
  )
  .replace(
    "return <button onClick={() => setCount(count() + 1)}>{count()}</button>;",
    "return <p><a data-docs href={import.meta.env.PUBLIC_DOCS_URL}>Docs</a>" +
      "<span data-secret>{String(import.meta.env[secretName])}</span>" +
      "<button onClick={() => setCount(count() + 1)}>{count()}</button></p>;",
  );
const environmentFile = (docs: string) => `PUBLIC_DOCS_URL=${docs}\nKARST_SSR_SECRET=server-only\n`;
const tailwindCss = '@import "tailwindcss";\n';
const noStyleFailure = async () =>
  expect((await service!.status()).diagnostics.map((row) => row.code)).not.toContain(
    "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
  );

it("admits SSR-off and SSR-on successors for a retained island without losing source or rows", async () => {
  const islandApp = environmentApp;
  const selected = await fixture(
    islandApp,
    true,
    tailwindCss,
    environmentFile("https://one.example"),
  );
  await selected.start(true);
  const ssr = await selected.document();
  const accepted = (await service!.status()).session;
  await noStyleFailure();
  expect(ssr.html).toContain("data-ssr-root");
  expect(ssr.html).toContain("bootstrap-shell-grant");
  expect(ssr.bootstrap.publicEnvironment).toEqual({ PUBLIC_DOCS_URL: "https://one.example" });
  // The snapshot (and each release event) carries the same values, for a page whose document did not.
  expect(ssr.snapshot.publicEnvironment).toEqual({ PUBLIC_DOCS_URL: "https://one.example" });
  expect(ssr.html).toMatch(/<a data-docs[^>]* href="https:\/\/one\.example"/u);
  expect(ssr.html).toMatch(/<span data-secret[^>]*>undefined<\/span>/u);
  expect(ssr.html).not.toContain("server-only");
  expect(ssr.revision.revision).toBe(6);
  await selected.stop();
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const rowId = "61616161-6161-4161-8161-616161616161";
  const database = new PGlite(databasePath);
  try {
    await database.query("insert into public.note (id, value) values ($1, $2)", [
      rowId,
      "retained row",
    ]);
  } finally {
    await database.close();
  }
  await selected.start(false);
  const csr = await selected.document();
  const csrAccepted = (await service!.status()).session;
  expect(csr.html).not.toContain("data-ssr-root");
  expect(csr.bootstrap.publicEnvironment).toEqual({ PUBLIC_DOCS_URL: "https://one.example" });
  expect(csr.snapshot.release).not.toEqual(ssr.snapshot.release);
  expect(csr.snapshot.release.projectId).toBe(ssr.snapshot.release.projectId);
  expect(csrAccepted).toMatchObject({ kind: "accepted", head: { seq: 1 } });
  await noStyleFailure();
  expect(await readFile(join(selected.project.root, "src/app.tsx"), "utf8")).toBe(islandApp);
  await selected.stop();
  await selected.start(true);
  const repaired = await selected.document();
  const restored = (await service!.status()).session;
  expect(repaired.snapshot.release).not.toEqual(csr.snapshot.release);
  expect(restored).toMatchObject({ kind: "accepted", head: { seq: 2 } });
  expect(restored).not.toEqual(accepted);
  expect(repaired.html).toContain("data-ssr-root");
  expect(repaired.html).toContain("bootstrap-shell-grant");
  expect(repaired.html).toContain("Same project");
  await noStyleFailure();
  expect(await readFile(join(selected.project.root, "src/app.tsx"), "utf8")).toBe(islandApp);
  expect(await readFile(join(selected.project.root, "src/App.css"), "utf8")).toBe(tailwindCss);
  await selected.stop();
  // Only `.env` changes: the same accepted session and publication serve the new value.
  await writeFile(join(selected.project.root, ".env"), environmentFile("https://two.example"));
  await selected.start(true);
  const unchanged = await selected.document();
  expect(unchanged.snapshot.release).toEqual(repaired.snapshot.release);
  expect((await service!.status()).session).toEqual(restored);
  expect(unchanged.bootstrap.publicEnvironment).toEqual({ PUBLIC_DOCS_URL: "https://two.example" });
  expect(unchanged.snapshot.publicEnvironment).toEqual({ PUBLIC_DOCS_URL: "https://two.example" });
  expect(unchanged.html).toMatch(/<a data-docs[^>]* href="https:\/\/two\.example"/u);
  await noStyleFailure();
  await selected.stop();
  const retained = new PGlite(databasePath);
  try {
    expect(
      (await retained.query("select value from public.note where id = $1", [rowId])).rows,
    ).toEqual([{ value: "retained row" }]);
  } finally {
    await retained.close();
  }
}, 180_000);

it("allows disabling SSR when the retained root is client-owned", async () => {
  const app =
    'import { createSignal } from "solid-js";\n' +
    "export default function App() { const [count, setCount] = createSignal(0); return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }\n";
  const selected = await fixture(app, true);
  await selected.start(true);
  const initial = await selected.document();
  const initialAccepted = (await service!.status()).session;
  expect(initial.html).toContain("data-ssr-root");
  expect(initial.revision.revision).toBe(9);
  await selected.stop();
  await selected.start(false);
  const csr = await selected.document();
  expect(csr.html).not.toContain("data-ssr-root");
  expect(csr.revision.revision).toBe(9);
  expect(csr.snapshot.release).not.toEqual(initial.snapshot.release);
  expect(csr.snapshot.release.projectId).toBe(initial.snapshot.release.projectId);
  expect((await service!.status()).session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
  expect((await service!.status()).session).not.toEqual(initialAccepted);
  expect(await readFile(join(selected.project.root, "src/app.tsx"), "utf8")).toBe(app);
}, 180_000);
