import { listedToolSpecsV1 } from "../../authoring-surface/src/diagnostic-guide.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire, isBuiltin } from "node:module";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";
import {
  browserPlatformAliasPlugin,
  deferredTypeScriptPlugin,
  exactExternalPlugin,
  NODE_ESM_REQUIRE_BANNER,
  REPO_ROOT,
} from "../scripts/assemble-release.mjs";

const requireFromPackage = createRequire(join(REPO_ROOT, "packages/karst/package.json"));
const { build } = requireFromPackage("esbuild");
const census = JSON.parse(
  await readFile(join(REPO_ROOT, "packages/karst/release-input-census.json"), "utf8"),
);
const run = promisify(execFile);

test("built native bridge executes an installed Pi worker and reads structured child results", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-built-codemode-"));
  try {
    await writeFile(join(root, "package.json"), '{"type":"module"}\n');
    const outfile = join(root, "bridge.js");
    const built = await build({
      absWorkingDir: REPO_ROOT,
      entryPoints: ["packages/cli/src/project/pi-mcp-extension.ts"],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
      metafile: true,
      banner: { js: NODE_ESM_REQUIRE_BANNER },
      plugins: [exactExternalPlugin(census), deferredTypeScriptPlugin()],
    });
    assert.ok(
      Object.values(built.metafile.outputs).some((output) =>
        output.imports.some(
          (entry) => entry.external && entry.path === "@earendil-works/pi-coding-agent",
        ),
      ),
    );
    assert.equal(
      Object.keys(built.metafile.inputs).some((path) => path.includes("pi-coding-agent/dist/")),
      false,
    );
    const externalPackages = new Set(
      Object.values(built.metafile.outputs)
        .flatMap((output) => output.imports)
        .filter((entry) => entry.external && !isBuiltin(entry.path))
        .map((entry) =>
          entry.path
            .split("/")
            .slice(0, entry.path.startsWith("@") ? 2 : 1)
            .join("/"),
        ),
    );
    for (const name of externalPackages) {
      assert.ok(
        census.exactInstalledDependencies.some((dependency) => dependency.name === name),
        `undeclared release dependency ${name}`,
      );
      let installed;
      for (const owner of ["packages/karst", "packages/cli", "packages/project-service", "."]) {
        try {
          installed = await realpath(join(REPO_ROOT, owner, "node_modules", name));
          break;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      assert.ok(installed, `missing declared release dependency ${name}`);
      const target = join(root, "node_modules", name);
      await mkdir(dirname(target), { recursive: true });
      await symlink(installed, target, "dir");
    }
    // This child resolves only the release's installed Pi entry. Executing codemode proves
    // that the upstream worker and QuickJS WASM remain reachable from that package.
    await writeFile(
      join(root, "proof.mjs"),
      `
import assert from "node:assert/strict";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { AGENT_PI_MCP_BRIDGE_SCHEMA, createAgentPiMcpExtension } from "./bridge.js";
const cwd = ${JSON.stringify(root)};
const spec = { name: "source_read", description: "Read attached source", inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] } };
let childCalls = 0;
const extension = createAgentPiMcpExtension({ ownerEpoch: "00112233445566778899aabbccddeeff",
  presentationProfile: () => "codemode",
  loadConfig: async () => ({ schema: AGENT_PI_MCP_BRIDGE_SCHEMA, server: { command: "unused", args: [], env: {} }, expectedTools: [spec] }),
  connect: async () => ({ listTools: async () => ({ tools: ${JSON.stringify(
    listedToolSpecsV1([
      {
        name: "source_read",
        description: "Read attached source",
        inputSchema: { type: "object", properties: {} },
        outputSchema: {
          type: "object",
          properties: { count: { type: "integer" } },
          required: ["count"],
        },
      },
    ]),
  )} }), close: async () => {},
    callTool: async () => { childCalls++; return { content: [{ type: "text", text: '{"count":7}' }], structuredContent: { count: 7 } }; } }) });
const settingsManager = SettingsManager.inMemory({});
const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager,
  noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
  systemPrompt: "Read source", extensionFactories: [extension] });
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getExtensions().errors, []);
const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: join(cwd, "models.json"),
  modelsStorePath: join(cwd, "models-store.json"), refreshOnCreate: false });
const { session } = await createAgentSession({ cwd, agentDir: cwd, settingsManager, resourceLoader,
  modelRuntime, sessionManager: SessionManager.inMemory(cwd), noTools: "builtin", tools: ["source_read", "codemode"] });
try {
  const errors = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  assert.deepEqual(errors, []);
  session.agent.state.messages = [{ role: "assistant", content: [{ type: "toolCall", id: "parent", name: "codemode", arguments: {} }],
    api: "openai-responses", provider: "scripted", model: "scripted", stopReason: "toolUse", timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }];
  const result = await session.agent.state.tools.find((tool) => tool.name === "codemode").execute("parent",
    { code: "const result = await tools.source_read({}); text(result.count + 1);" });
  assert.equal(result.isError, undefined);
  assert.match(result.content.filter((block) => block.type === "text").map((block) => block.text).join("\\n"), /8/);
  assert.equal(childCalls, 1);
  console.log("installed Pi worker and QuickJS structured child proof passed");
} finally { session.dispose(); }
`,
    );
    const { stdout } = await run(process.execPath, [join(root, "proof.mjs")], {
      cwd: root,
      timeout: 60_000,
    });
    assert.match(stdout, /structured child proof passed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

test("browser bridge factories use the image loader with no external or bundled Pi copy", async () => {
  const built = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: ["packages/cli/src/project/pi-mcp-extension.ts"],
    outfile: "/tmp/karst-browser-bridge.js",
    write: false,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    metafile: true,
    plugins: [
      browserPlatformAliasPlugin(),
      exactExternalPlugin(census),
      deferredTypeScriptPlugin(),
    ],
  });
  const inputs = Object.keys(built.metafile.inputs);
  assert.ok(inputs.includes("packages/project-service/src/browser-pi-library.ts"));
  assert.equal(inputs.includes("packages/project-service/src/pi-library.ts"), false);
  assert.equal(
    inputs.some((path) => path.includes("pi-coding-agent/dist/")),
    false,
  );
  for (const output of Object.values(built.metafile.outputs)) {
    assert.equal(
      output.imports.some((entry) => entry.external && entry.path.includes("pi-coding-agent")),
      false,
    );
  }
});
