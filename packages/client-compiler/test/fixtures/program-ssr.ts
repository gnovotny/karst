// Shared by the `program-client-only*` tests: the fixture page rendered by Solid's server
// build, and a fake installed `ProgramHost` standing in for the browser shell's.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRoot, runWithOwner, useContext } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { insert } from "@solidjs/web";

import { nativeUiBackendTransform } from "../../src/compile/jsx-backend";
import {
  installProgramHost,
  type ProgramMountRequest,
  type ProgramMountStatus,
} from "../../../client-runtime/src/image/program-host";
import { Theme } from "./program-page";

export const RENDER_ID = "mp";
const FIXTURES = dirname(fileURLToPath(import.meta.url));
const PAGE = join(FIXTURES, "program-page.tsx");

/**
 * The page rendered by Solid's server build, the hydration bootstrap already evaluated, mounted
 * in a fresh `<div>` in the document. Bundled and rendered in a Node child: esbuild and the fork
 * aliases need Node's realm, which Vitest's jsdom environment replaces.
 */
export async function serverRenderedRoot(): Promise<{ root: HTMLElement; html: string }> {
  const code = await nativeUiBackendTransform(readFileSync(PAGE, "utf8"), PAGE, "ssr");
  const runner = `
    process.setUncaughtExceptionCaptureCallback((e) => { process.stderr.write(String(e?.stack ?? e).replaceAll(/data:[^\\s)]+/g, "data:<bundle>") + "\\n"); process.exit(1); });
    import { build } from "esbuild";
    import { solidForkEsbuild } from ${JSON.stringify(pathToFileURL(join(FIXTURES, "..", "solid-fork-esbuild.ts")).href)};
    let code = "";
    for await (const chunk of process.stdin) code += chunk;
    const built = await build({
      stdin: { contents: code, resolveDir: ${JSON.stringify(FIXTURES)}, loader: "js" },
      bundle: true, platform: "node", format: "esm", target: "node24", conditions: ["node", "import"],
      ...solidForkEsbuild("server"), logLevel: "silent", write: false,
    });
    const page = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].contents).toString("base64"));
    process.stdout.write(JSON.stringify(await page.run()));`;
  const entry = `${code}
    import { renderToStream, generateHydrationScript } from "@solidjs/web";
    export async function run() {
      return { html: await renderToStream(() => App(), { renderId: ${JSON.stringify(RENDER_ID)} }),
        script: generateHydrationScript() };
    }`;
  const { html, script } = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", runner], {
    cwd: join(FIXTURES, "..", ".."),
    input: entry,
    encoding: "utf8",
  })) as { html: string; script: string };
  const bootstrap = /<script[^>]*>([\s\S]*)<\/script>/.exec(script)?.[1];
  if (bootstrap === undefined) throw new Error("the server rendered no hydration bootstrap");
  (0, eval)(bootstrap);
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = html;
  return { root, html };
}

export function running(programId: string): ProgramMountStatus {
  return {
    phase: "running",
    settledHead: `${programId}@1`,
    compatibility: "eligible",
    runningRevision: `${programId}@1`,
    streaming: false,
    error: null,
    resetSignals: [],
  };
}

export const THROWING_PROGRAM = "throws";

/**
 * Installs a host that renders `program <id> <label> <theme>` into the container under the
 * request's owner, the way a program instance consumes the providers around its mount position.
 * It refuses a mount under an active hydration context, as the program runtime does (KST_PROGRAM_CLIENT_RENDER_REFUSED), and
 * throws synchronously for `THROWING_PROGRAM`.
 */
export function installFakeHost(): { request: ProgramMountRequest; disposed: boolean }[] {
  const mounts: { request: ProgramMountRequest; disposed: boolean }[] = [];
  installProgramHost({
    mount(request) {
      if (sharedConfig.hydrating) throw new Error("mounted under an active hydration context");
      if (request.programId === THROWING_PROGRAM) throw new TypeError("host exploded");
      const row = { request, disposed: false };
      mounts.push(row);
      let dispose!: () => void;
      runWithOwner(request.owner as never, () => createRoot((done) => {
        dispose = done;
        const theme = useContext(Theme);
        const span = document.createElement("span");
        span.className = "program";
        insert(span, () => `program ${request.programId} ${String(request.props?.["label"])} ${theme}`);
        request.container.appendChild(span);
      }));
      return {
        status: () => running(request.programId!),
        subscribe: () => () => {},
        dispose() {
          row.disposed = true;
          dispose();
        },
      };
    },
  });
  return mounts;
}
