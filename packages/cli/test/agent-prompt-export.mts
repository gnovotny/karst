import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { materializeTemplate } from "../src/create.js";
import { embeddedTemplate } from "../src/create-templates.js";
import { attachAgentControl, detachAgentControl } from "../src/project/control-client.js";
import { verifyAttachedAgentGrant } from "../src/project/agent-system-prompt.js";
import {
  digestAgentPromptBytes,
  digestAgentToolManifest,
  type ComposedAgentPrompt,
} from "../../authoring-surface/src/agent-prompt-compiler.js";
import { modelToolParametersV1 } from "../../authoring-surface/src/final-authoring-surface.js";
import {
  PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER,
  conversationComposedPrompt,
  type ProjectAgentCompositionMaterial,
  type ProjectAgentCompositionMaterialResolver,
} from "../../project-service/src/agent-composition.js";
import {
  CONVERSATION_PRESETS,
  conversationPolicyV1,
  type ConversationPresetId,
} from "../../project-service/src/conversation-policy.js";
import { programChatProjectSourceForConfiguration } from "../../project-service/src/definition.js";
import { createProjectCatalogServing } from "../../project-service/src/catalog-serving.js";
import { localProjectDeployment } from "../../project-service/src/local-deployment.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { nodeProjectRootFileSystem } from "../../project-service/src/node-adapters.js";
import { startNodeProjectService } from "../../project-service/src/node-project-service.js";
import { validateProjectRoot } from "../../project-service/src/project-root.js";
import { reserveLoopbackPort } from "../../project-service/src/local-process-lifecycle.js";
import {
  installTestChatExport,
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  TEST_RUNTIME_PACKAGE_ROOT,
  TEST_KARST_SOLID_PEER_EDGES,
} from "../../project-service/test/project-dependencies-fixture.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const usage =
  "node tools/agent-prompt-export/run.mjs [--out NEW_DIRECTORY] [--preset standard|reduced|program] [--terminal] [--program PROGRAM_ID] [--instruction-set ID]... [--auth]";
const provenance =
  "Captured from the production project-service attachment path with existing local integration dependency/runtime fixtures. No provider model was launched. This is not an installed-release capture.";

let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    interrupted = true;
  });
}
/** An instruction option selection as the inventory names it: its ids, `default` for none. */
function instructionLabel(selection: readonly string[]): string {
  return selection.length === 0 ? "default" : selection.join(", ");
}

function checkInterrupted(): void {
  if (interrupted) throw new Error("Prompt export interrupted");
}

/**
 * The composed prompt of a conversation with `preset`, from the startup material, by the grant's
 * own rule. Reduced is an application's opt-in; a program conversation is bound to `programId`. A
 * named `instructionSet` (a list of instruction options) is the conversation's, as a Helm create
 * that names it gives; otherwise it is the project's.
 */
function presetComposedPrompt(
  material: ProjectAgentCompositionMaterial,
  preset: ConversationPresetId,
  programId: string,
  instructionSet: readonly string[] | undefined,
): ComposedAgentPrompt {
  const projectTarget =
    preset !== "program" ||
    programChatProjectSourceForConfiguration(material.startup.configuration);
  const policy = conversationPolicyV1(preset, projectTarget ? {} : { projectTarget: false });
  return conversationComposedPrompt(material, {
    ...(preset === "program" ? { boundProgram: programId } : {}),
    ...(instructionSet === undefined ? {} : { instructionSet }),
    policy,
  });
}

/**
 * The production resolver, with the startup composed prompt replaced by `preset`'s. The service's
 * terminal attachment path then compiles that prompt against its real attachment facts. Its bound
 * surface and grant keep the standard roster and that roster's digest, which the control
 * protocol checks; the export reports the preset's own roster instead.
 */
function presetResolver(
  preset: ConversationPresetId,
  programId: string,
  instructionSet: readonly string[] | undefined,
  selected: { composed?: ComposedAgentPrompt },
): ProjectAgentCompositionMaterialResolver {
  return Object.freeze(
    Object.assign(
      (input: Parameters<ProjectAgentCompositionMaterialResolver>[0]) => {
        const material = PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER(input);
        const composed = presetComposedPrompt(material, preset, programId, instructionSet);
        selected.composed = composed;
        return Object.freeze({
          ...material,
          composedPrompt: Object.freeze({
            ...composed,
            manifestDigest: material.composedPrompt.manifestDigest,
          }),
        });
      },
      { registries: PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries },
    ),
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      preset: { type: "string", default: "standard" },
      terminal: { type: "boolean", default: false },
      program: { type: "string", default: "dashboard" },
      "instruction-set": { type: "string", multiple: true },
      auth: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const preset = values.preset as ConversationPresetId;
  if (!(CONVERSATION_PRESETS as readonly string[]).includes(preset)) {
    throw new Error(`--preset must be one of ${CONVERSATION_PRESETS.join(", ")}`);
  }
  if (values.terminal && preset !== "standard") {
    throw new Error("--terminal shows the standard policy without question tools");
  }
  // Each `--instruction-set` names one option; none takes the project's selection.
  const instructionSet = values["instruction-set"];
  const registry = PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries.instructionSets;
  if (instructionSet !== undefined) {
    try {
      registry.resolve(instructionSet);
    } catch (error) {
      throw new Error(
        `--instruction-set ${instructionSet.join(" ")}: ${error instanceof Error ? error.message : String(error)}; registered options: ${registry.options.map(({ id }) => id).join(", ")}`,
      );
    }
  }
  if (values.terminal && instructionSet !== undefined) {
    throw new Error("--terminal shows the project's instruction options; drop --instruction-set");
  }
  try {
    await access(join(TEST_RUNTIME_PACKAGE_ROOT, "frozen", "frozen-manifest.json"));
  } catch {
    throw new Error("Prepare the runtime fixture first: pnpm test:fixture:project-service-runtime");
  }
  const outputDirectory =
    values.out === undefined
      ? await mkdtemp(join(tmpdir(), "karst-agent-prompt-"))
      : resolve(values.out);
  if (values.out !== undefined) await mkdir(outputDirectory);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "karst-prompt-project-"));
  let result: { outputDirectory: string; byteLength: number; promptDigest: string };
  try {
    const template = embeddedTemplate(
      "prompt-export",
      "0.0.0-test",
      "pnpm",
      "11.3.0",
      undefined,
      [],
    );
    const projectRoot = join(temporaryRoot, "project");
    await materializeTemplate(projectRoot, template);
    if (values.auth) {
      // The auth-enabled posture: the starter's configuration with `auth.enabled`.
      const configurationPath = join(projectRoot, "karst.config.json");
      const configuration = JSON.parse(await readFile(configurationPath, "utf8")) as object;
      await writeFile(
        configurationPath,
        `${JSON.stringify({ ...configuration, auth: { enabled: true } }, null, 2)}\n`,
      );
    }
    await installTestReleasePackages(projectRoot);
    // The default starter imports `karst/chat`, which the release stand-ins leave out.
    await installTestChatExport(projectRoot);
    const installed = await installTestDependencies(projectRoot, TEST_KARST_SOLID_PEER_EDGES);
    const project = await validateProjectRoot(projectRoot, nodeProjectRootFileSystem);
    checkInterrupted();
    const selected: { composed?: ComposedAgentPrompt } = {};
    const service = await startNodeProjectService(
      project,
      { browserPort: await reserveLoopbackPort() },
      {
        ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
        projectDependencies: installed,
        // One thread: the resolver is a function and the fixture's lockfile is not data, which a
        // Worker's input must be.
        boundaryMode: "direct",
        ...(values.terminal
          ? {}
          : {
              agentCompositionMaterialResolver: presetResolver(
                preset,
                values.program,
                instructionSet,
                selected,
              ),
            }),
      },
    );
    try {
      checkInterrupted();
      const attached = await attachAgentControl(project, nodeDuplexChannel);
      try {
        // Keep the original lease for cleanup even if artifact verification refuses.
        const attachedGrant = verifyAttachedAgentGrant(attached.attachment);
        // A preset's roster is its composed prompt's; the terminal attachment reports its own.
        const grant =
          selected.composed === undefined
            ? attachedGrant
            : {
                ...attachedGrant,
                manifest: selected.composed.manifest,
                manifestDigest: digestAgentToolManifest(selected.composed.manifest),
              };
        const catalog = createProjectCatalogServing({
          deployment: localProjectDeployment(project.configuration),
        });
        const byteLength = Buffer.byteLength(grant.prompt, "utf8");
        const promptSections = grant.promptSections;
        if (
          promptSections.reduce((total, section) => total + section.byteLength, 0) !== byteLength
        ) {
          throw new Error("Prompt section measurements do not sum to the captured prompt size");
        }
        const inlineSourceBytes =
          promptSections.find((section) => section.id === "project:inline-source")?.byteLength ?? 0;
        const nonSourceBytes = byteLength - inlineSourceBytes;
        const commit = execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: repositoryRoot,
          encoding: "utf8",
        }).trim();
        const checkoutChanges = execFileSync("git", ["status", "--short"], {
          cwd: repositoryRoot,
          encoding: "utf8",
        }).trim();
        const sourceTopics = (
          await readdir(join(repositoryRoot, "packages/authoring-surface/guidance"))
        )
          .filter((name) => name.endsWith(".md"))
          .sort();
        // Every section id is its source name, `<file>:<section>` of prompts/<file>.md.
        const rows = promptSections.map((section) => {
          const file = /^([a-z-]+):/u.exec(section.id)?.[1];
          if (file === undefined)
            throw new Error(`Rendered section ${section.id} names no prompt file`);
          return [
            section.id,
            `packages/authoring-surface/prompts/${file}.md`,
            `${section.byteLength} bytes`,
          ] as const;
        });
        const inventory = [
          "# Karst system-prompt export",
          "",
          provenance,
          "",
          `- Checkout: ${commit}${checkoutChanges ? " (with local changes)" : ""}`,
          `- Selection: ${grant.protocolIds.join(", ")} / ${instructionLabel(selected.composed?.instructionSet.selection ?? grant.instructionSet)}`,
          `- Conversation preset: ${preset}${preset === "program" ? ` (bound program ${values.program})` : ""}${values.terminal ? "; terminal attachment" : "; prompt compiled by the terminal attachment path from this preset's composed prompt"}`,
          `- Prompt: ${byteLength} UTF-8 bytes; ${grant.promptDigest}`,
          `- Accepted source is inlined when it is at most 4 files and 4096 bytes.`,
          `- Measured prompt material: ${nonSourceBytes} bytes excluding inline source; ${inlineSourceBytes} inline-source bytes.`,
          `- Tool manifest: ${grant.manifestDigest}`,
          "- system-prompt.md contains the exact captured bytes, with no added heading or newline.",
          "- manifest.json contains the whole tool schemas, which validate arguments; model-tools.json contains what the model reads (modelToolParametersV1).",
          "",
          "## Embedded prompt inputs, in order",
          "",
          "| Section | Source | Contribution |",
          "| --- | --- | --- |",
          ...rows.map(
            ([name, path, detail]) =>
              `| ${name} | [${path}](${join(repositoryRoot, path)}) | ${detail} |`,
          ),
          "",
          `Total: ${byteLength} UTF-8 bytes. Each contribution includes its leading section separator, so the rows sum to the exact captured size.`,
          "",
          "Composition: packages/project-service/src/node-project-service.ts → catalog-serving.ts + agent-composition.ts → packages/authoring-surface/src/agent-prompt-compiler.ts. Runtime attachment supplies the accepted snapshot; the CLI verifier checks both artifact digests.",
          "",
          "## Guidance advertised for retrieval",
          "",
          ...catalog.guidanceServing.topics.map(
            (topic) =>
              `- ${topic.topic}: ${topic.sections.length} advertised sections. Retrieved on demand.`,
          ),
          "",
          "The catalog is generated from packages/catalog/src/solid-roster/guidance.ts and catalog exports/types by scripts/gen-solid-catalog-roster.mts into knowledge.gen.ts; knowledge.ts renders the selected directory.",
          "",
          "Markdown topic sources on disk feed packages/authoring-surface/src/guidance.gen.ts. packages/authoring-surface/src/serving.ts applies capability filtering; presence on disk does not imply availability:",
          "",
          ...sourceTopics.map((name) => `- packages/authoring-surface/guidance/${name}`),
          "",
          "## Live tools",
          "",
          ...grant.manifest.tools.map((tool) => `- ${tool.name}: ${tool.description}`),
          "",
          "## Attachment snapshot",
          "",
          "```json",
          JSON.stringify(grant.snapshot, null, 2),
          "```",
          "",
          "## Limits of this capture",
          "",
          "This exporter records the current production composition; it does not inject repository AGENTS.md, builder-agent skills, extra starter guidance, or any other prompt text.",
          "",
          "The temporary project and service are removed after capture. Attachment credentials are used only for detach and are never exported.",
          "",
        ].join("\n");
        checkInterrupted();
        await writeFile(join(outputDirectory, "system-prompt.md"), grant.prompt, { flag: "wx" });
        await writeFile(
          join(outputDirectory, "manifest.json"),
          `${JSON.stringify(grant.manifest, null, 2)}\n`,
          { flag: "wx" },
        );
        await writeFile(
          join(outputDirectory, "model-tools.json"),
          `${JSON.stringify(
            grant.manifest.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: modelToolParametersV1(tool.inputSchema),
            })),
            null,
            2,
          )}\n`,
          { flag: "wx" },
        );
        await writeFile(join(outputDirectory, "inventory.md"), inventory, { flag: "wx" });
        const written = await readFile(join(outputDirectory, "system-prompt.md"), "utf8");
        if (written !== grant.prompt || digestAgentPromptBytes(written) !== grant.promptDigest) {
          throw new Error("Written prompt does not match captured bytes and digest");
        }
        result = { outputDirectory, byteLength, promptDigest: grant.promptDigest };
      } finally {
        await detachAgentControl(project, nodeDuplexChannel, attached.attachment);
      }
    } finally {
      await service.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
  console.log(JSON.stringify(result));
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Prompt export failed");
  process.exitCode = 1;
});
