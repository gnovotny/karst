// Pi's agent loop carries `patches/@earendil-works__pi-agent-core@1.7.0.patch` (docs/ENVIRONMENT.md
// D48), which npm never applies: a release installed with `npm install --global` loaded the stock
// loop, so a thrown `toolResult` became an error result. `loadPatchedPiAgentLoop` loads the release's
// patched copy in its place. Each case runs in its own Node process: the load hook is process-wide.
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

import { PATCHED_PI_AGENT_LOOP_LINE } from "../src/pi-library.js";

const PI_LIBRARY = join(dirname(fileURLToPath(import.meta.url)), "../src/pi-library.ts");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** An installed agent core whose loop exports `patched`, and the release's copy beside it. */
async function install(installed: { version: string; source: string }) {
  const root = await mkdtemp(join(tmpdir(), "karst-pi-agent-loop-"));
  roots.push(root);
  const core = join(root, "node_modules/@earendil-works/pi-agent-core");
  await mkdir(join(core, "dist"), { recursive: true });
  const manifest = (version: string) =>
    JSON.stringify({ name: "@earendil-works/pi-agent-core", version, type: "module" });
  await writeFile(join(core, "package.json"), manifest(installed.version));
  await writeFile(join(core, "dist/agent-loop.js"), installed.source);
  await writeFile(join(core, "dist/index.js"), 'export { patched } from "./agent-loop.js";\n');
  const copy = join(root, "dist/pi-agent-core");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "package.json"), manifest("1.7.0"));
  await writeFile(
    join(copy, "agent-loop.js"),
    `${PATCHED_PI_AGENT_LOOP_LINE}\nexport const patched = "release copy";\n`,
  );
  return { index: join(core, "dist/index.js"), copy: `${pathToFileURL(copy).href}/` };
}

/** What the installed index's `patched` is, loaded with or without the hook. */
function load(fixture: { index: string; copy: string }, hook: boolean): string {
  const script = [
    `const { loadPatchedPiAgentLoop } = await import(${JSON.stringify(pathToFileURL(PI_LIBRARY).href)});`,
    hook ? `loadPatchedPiAgentLoop(new URL(${JSON.stringify(fixture.copy)}));` : "",
    `try { console.log((await import(${JSON.stringify(pathToFileURL(fixture.index).href)})).patched); }`,
    "catch (error) { console.log(`refused: ${JSON.stringify(error.diagnostic)}`); }",
  ].join("\n");
  return execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "" },
  }).trim();
}

describe("Pi's agent loop", () => {
  test("an install without the patch loads the release's patched copy", async () => {
    const fixture = await install({ version: "1.7.0", source: "export const patched = false;\n" });
    expect(load(fixture, false)).toBe("false");
    expect(load(fixture, true)).toBe("release copy");
  });

  test("an install with the patch loads as installed", async () => {
    const fixture = await install({
      version: "1.7.0",
      source: `${PATCHED_PI_AGENT_LOOP_LINE}\nexport const patched = "installed";\n`,
    });
    expect(load(fixture, true)).toBe("installed");
  });

  test("another unpatched version refuses rather than run either loop", async () => {
    const fixture = await install({ version: "1.8.0", source: "export const patched = false;\n" });
    const params = {
      package: "@earendil-works/pi-agent-core",
      version: "1.8.0",
      patch: "patches/@earendil-works__pi-agent-core@1.7.0.patch",
      file: await realpath(fixture.index.replace(/index\.js$/u, "agent-loop.js")),
    };
    expect(JSON.parse(load(fixture, true).replace(/^refused: /u, ""))).toEqual({
      code: "KST_RELEASE_PATCH_NOT_APPLICABLE",
      fault: "system",
      params,
      repair: { id: "report-system-fault", params },
    });
  });
});
