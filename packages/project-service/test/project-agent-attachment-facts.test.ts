import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import type { FinalProjectHeadRefV2 } from "@karst/authoring";
import { describe, expect, it } from "vitest";

import {
  composeProjectAgentAttachmentFacts as composeFacts,
  type ComposeProjectAgentAttachmentFactsInput,
} from "../src/project-agent-attachment-facts.js";
import { appConfigNorm } from "./helpers/app-config-norm.js";
import {
  renderProjectFacts as renderFactsSections,
  type AgentPromptProjectFacts,
} from "../../authoring-surface/src/agent-project-guidance";
import {
  INSTRUCTION_SETS,
  PROMPT_FRAGMENTS,
} from "../../authoring-surface/src/prompt-fragments.gen";
import { readStarter } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import { RELEASE_DIRECT_PACKAGES } from "../src/release-direct-packages.js";

/** The facts of `input` with its snapshot's NF, as an attach reads them. */
const composeProjectAgentAttachmentFacts = (input: ComposeProjectAgentAttachmentFactsInput) =>
  composeFacts({
    ...input,
    acceptedNorm: appConfigNorm(
      input.source.files.map((file) => ({
        path: file.path,
        source: new TextDecoder().decode(file.bytes),
      })),
    ),
  });

/** prompts/project.md section facts, as the default instruction set renders it. */
const renderProjectFacts = (facts: AgentPromptProjectFacts): string =>
  renderFactsSections(INSTRUCTION_SETS.default!, facts)
    .map((section) => section.text)
    .join("\n\n");

/** prompts/project.md section facts: the line `flag` selects, as written. */
function factsTemplate(flag: string): string {
  return PROMPT_FRAGMENTS["project:facts"].find((candidate) =>
    candidate.when.some(
      (condition) => "flag" in condition && condition.flag === flag && condition.present,
    ),
  )!.text;
}

/** That line with its placeholders filled from `values`. */
const factsLine = (flag: string, values: Readonly<Record<string, string>>) =>
  factsTemplate(flag).replace(/\{\{(\w+)\}\}/gu, (_, name: string) => values[name]!);

/** The line's text before its first placeholder: present exactly when the line is selected. */
const factsLead = (flag: string) => factsTemplate(flag).split("{{")[0]!;

const HEAD: FinalProjectHeadRefV2 = Object.freeze({
  sessionId: "session-1",
  walEpoch: "epoch-1",
  seq: 7,
  projectId: `npr2_b3:${"2".repeat(32)}`,
});

const DIGEST = `b3:${"1".repeat(32)}` as const;

/** The empty starter's settings: no text set, the default theme in system mode, no overrides. */
const STARTER_APP = {
  config: { name: null, description: null, tagline: null, footer: null, navLayout: null },
  theme: {
    path: "src/app.css",
    preset: null,
    mode: "system",
    colors: {},
    darkColors: {},
    fonts: {},
    radius: null,
  },
};

function publication(
  head: FinalProjectHeadRefV2 = HEAD,
  selectedEntries: readonly string[] = ["src/app.css"],
): NonNullable<ComposeProjectAgentAttachmentFactsInput["publication"]> {
  return Object.freeze({
    acceptedHead: head,
    carrier: Object.freeze({ path: "src/app.tsx", moduleId: "module-1" }),
    stylesheetGraph: Object.freeze({
      selectedEntries: Object.freeze([...selectedEntries]),
      graphId: "graph-1",
      compileInputId: `sci2_b3:${"4".repeat(32)}`,
      artifactId: DIGEST,
      cssDigest: DIGEST,
    }),
  });
}

async function starterSnapshot(name = "empty") {
  const files = await Promise.all(
    readStarter(name, CHECKOUT_STARTERS).files.map(async (file) => {
      const bytes = new TextEncoder().encode(file.content);
      return Object.freeze({
        path: file.path,
        bytes,
        contentHash: await sourceContentHash(bytes),
      });
    }),
  );
  return Object.freeze({
    revision: 1 as const,
    snapshot: Object.freeze({
      revision: 3 as const,
      head: HEAD,
      accepted: Object.freeze({
        acceptedRevisionId: `apr2_b3:${"3".repeat(32)}` as const,
        acceptedRecordId: `aprr3_b3:${"4".repeat(32)}` as const,
      }),
      derivationContextId: `dc1_b3:${"5".repeat(32)}` as const,
    }),
    files: Object.freeze(files.sort((left, right) => left.path.localeCompare(right.path))),
  });
}

describe("project agent attachment facts", () => {
  it("projects exact accepted publication facts and complete small source", async () => {
    const source = await starterSnapshot();
    const facts = composeProjectAgentAttachmentFacts({
      source,
      publication: publication(),
      clientEnabled: true,
    });

    expect(facts.acceptedHead).toEqual({
      sessionId: HEAD.sessionId,
      walEpoch: HEAD.walEpoch,
      seq: HEAD.seq,
      normalizedProjectId: HEAD.projectId,
    });
    expect(facts.client).toEqual({
      solidVersion: RELEASE_DIRECT_PACKAGES["solid-js"],
      entryPath: "src/app.tsx",
      importedStylesheetPaths: ["src/app.css"],
      app: STARTER_APP,
    });
    expect(facts.inlineSource?.files).toEqual(
      source.files.map((file) => ({
        path: file.path,
        source: new TextDecoder().decode(file.bytes),
      })),
    );
    expect(Object.isFrozen(facts.inlineSource?.files)).toBe(true);
  });

  it("states the working-draft surface without naming one conversation's draft", async () => {
    const source = await starterSnapshot();
    const off = composeProjectAgentAttachmentFacts({
      source,
      publication: publication(),
      clientEnabled: true,
    });
    expect(off.workingDraft).toBeUndefined();
    expect(renderProjectFacts(off)).not.toContain("Working draft");

    const on = composeProjectAgentAttachmentFacts({
      source,
      publication: publication(),
      clientEnabled: true,
      workingDraft: { served: true },
    });
    expect(on.workingDraft).toEqual({ served: true });
    const rendered = renderProjectFacts(on);
    expect(rendered).toContain("Working draft:");
    // Observations report a head, not a pending-path list. Shared outcome
    // guidance owns mutation-result interpretation; facts do not repeat it.
    expect(rendered).not.toContain("A refused or confirmation-required result");
    expect(rendered).not.toMatch(/its result's pending list|observation.*pending list/u);
    // The facts are compiled once per attachment while the conversation key is
    // per-request private metadata, so they state the surface, never a key,
    // a draft revision or one conversation's pending paths.
    expect(JSON.stringify(on.workingDraft)).toBe('{"served":true}');
    expect(rendered).not.toMatch(/attachmentKey|adr3_b3:/u);
  });

  it("states a held start's refusal rows and repair steps, without app settings", async () => {
    const source = await starterSnapshot();
    const rows = [
      {
        code: "KST_STARTUP_UPGRADE_HELD",
        message: "The start is held and nothing serves:\n  the installed dependencies changed",
        repair: {
          id: "repair-held-source",
          params: { reason: "installed-dependencies", sourceMode: "history" },
        },
      },
      {
        code: "KST_DEPENDENCY_IMPORT_UNRESOLVED",
        message: 'Package "karst-fixture-greet" has no "greet"',
        repair: { id: "replace-dependency", params: { package: "karst-fixture-greet" } },
      },
      { code: "KST_TYPE_ERROR", message: "Type 'string' is not assignable to type 'number'." },
    ];
    // A held head has no recovered NF: the facts compose without one.
    const held = composeFacts({
      source,
      publication: publication(),
      clientEnabled: true,
      heldStart: { rows },
    });
    expect(held.client?.app).toBeUndefined();
    const rendered = renderProjectFacts(held);
    // The lead names every cause a hold row can name; the hold row follows first, each row on its
    // own line, a multi-line message on one.
    expect(rendered).toContain(
      [
        "Held start: nothing serves. The installed dependencies, the selected type checker or the project settings in karst.config.json changed since the accepted source was accepted, and under them that source fails or asks for a confirmation:",
        '- KST_STARTUP_UPGRADE_HELD: The start is held and nothing serves: the installed dependencies changed (repair repair-held-source {"reason":"installed-dependencies","sourceMode":"history"})',
        '- KST_DEPENDENCY_IMPORT_UNRESOLVED: Package "karst-fixture-greet" has no "greet" (repair replace-dependency {"package":"karst-fixture-greet"})',
        "- KST_TYPE_ERROR: Type 'string' is not assignable to type 'number'.",
        "",
        "Repair it in the working draft with apply_patch or source_edit on the project target.",
      ].join("\n"),
    );
    expect(rendered).toContain("Done when an edit or accept_draft answers saved.");
    expect(rendered).not.toContain("App settings now");
    // An unheld attach names no hold.
    const open = renderProjectFacts(
      composeProjectAgentAttachmentFacts({
        source,
        publication: publication(),
        clientEnabled: true,
      }),
    );
    expect(open).not.toContain("Held start");
    expect(open).toContain("App settings now");
  });

  it("names the routing configuration only when the project configures it", async () => {
    const source = await starterSnapshot();
    const compose = (routing?: {
      readonly directory: string;
      readonly pages: "files" | "explicit";
    }) =>
      renderProjectFacts(
        composeProjectAgentAttachmentFacts({
          source,
          publication: publication(),
          clientEnabled: true,
          ...(routing === undefined ? {} : { routing }),
        }),
      );
    const unrouted = compose();
    expect(unrouted).not.toContain(factsLead("filePages"));
    expect(unrouted).not.toContain(factsLead("explicitPages"));
    expect(compose({ directory: "src/routes", pages: "files" })).toContain(
      factsLine("filePages", { routingDirectory: '"src/routes"' }),
    );
    expect(compose({ directory: "src/api", pages: "explicit" })).toContain(
      factsLine("explicitPages", { routingDirectory: '"src/api"' }),
    );
  });

  it("names the no-access collections only when it is given some, and counts what the cap left out", async () => {
    const source = await starterSnapshot();
    const render = (noAccessCollections?: { names: readonly string[]; omitted: number }) =>
      renderProjectFacts(
        composeProjectAgentAttachmentFacts({
          source,
          publication: publication(),
          clientEnabled: true,
          ...(noAccessCollections === undefined ? {} : { noAccessCollections }),
        }),
      );
    const lead = factsLead("openCollections");
    expect(render()).not.toContain(lead);
    // Every collection declares access: nothing to name.
    expect(render({ names: [], omitted: 0 })).not.toContain(lead);
    expect(render({ names: ["notes", "tasks"], omitted: 0 })).toContain(
      factsLine("openCollections", { openCollections: "notes, tasks" }),
    );
    expect(render({ names: ["notes"], omitted: 3 })).toContain(": notes, and 3 more.");
    expect(render({ names: ["notes"], omitted: 0 })).not.toContain("program");
  });

  it("states the app metadata module only when the accepted head holds it", async () => {
    const source = await starterSnapshot();
    const without = Object.freeze({
      ...source,
      files: Object.freeze(source.files.filter((file) => file.path !== "src/app-config.ts")),
    });
    const facts = (
      input: ComposeProjectAgentAttachmentFactsInput["source"],
      clientEnabled = true,
    ) => composeProjectAgentAttachmentFacts({ source: input, publication: null, clientEnabled });
    const line = factsTemplate("appConfig");
    expect(facts(source).client?.app?.config).toEqual(STARTER_APP.config);
    expect(renderProjectFacts(facts(source))).toContain(line);
    expect(facts(without).client?.app?.config).toEqual({
      uneditable: "missing",
      path: "src/app-config.ts",
    });
    expect(renderProjectFacts(facts(without))).not.toContain(line);
    // Without the client capability no entry renders the module's values.
    expect(renderProjectFacts(facts(source, false))).not.toContain(line);
  });

  it("reports the app settings as app.update reads them, in a bounded block the facts render as JSON", async () => {
    const source = await starterSnapshot();
    const edited = async (files: Readonly<Record<string, string>>) =>
      Object.freeze({
        ...source,
        files: Object.freeze(
          await Promise.all(
            source.files.map(async (file) => {
              const text = files[file.path];
              if (text === undefined) return file;
              const bytes = new TextEncoder().encode(text);
              return Object.freeze({
                path: file.path,
                bytes,
                contentHash: await sourceContentHash(bytes),
              });
            }),
          ),
        ),
      });
    const facts = composeProjectAgentAttachmentFacts({
      source: await edited({
        "src/app-config.ts": `import type { AppConfig } from "karst/catalog";\nconst NAME = "N";\nexport const app: AppConfig = { name: NAME, description: "${"d".repeat(400)}", tagline: "Fresh" };\n`,
        "src/app.css": `@import "tailwindcss";\n@import "karst/catalog/theme.css";\n@import "karst/catalog/themes/mono.css";\n\n:where(:root):not(.dark) {\n  --primary: #336699;\n}\n\n:root {\n  --radius: 1rem;\n  --karst-color-mode: dark;\n}\n`,
      }),
      publication: null,
      clientEnabled: true,
    });
    const app = facts.client!.app;
    expect(app).toEqual({
      config: {
        name: { expression: "NAME" },
        description: `${"d".repeat(299)}…`,
        tagline: "Fresh",
        footer: null,
        navLayout: null,
      },
      theme: {
        path: "src/app.css",
        preset: "mono",
        mode: "dark",
        colors: { primary: "#336699" },
        darkColors: {},
        fonts: {},
        radius: "1rem",
      },
    });
    expect(renderProjectFacts(facts)).toContain(JSON.stringify(app));
    // Two stylesheets importing the catalog theme: no app stylesheet to edit, both named.
    const two = composeProjectAgentAttachmentFacts({
      source: Object.freeze({
        ...source,
        files: Object.freeze([
          ...source.files,
          {
            path: "src/other.css",
            bytes: new TextEncoder().encode('@import "karst/catalog/theme.css";\n'),
            contentHash: await sourceContentHash(
              new TextEncoder().encode('@import "karst/catalog/theme.css";\n'),
            ),
          },
        ]),
      }),
      publication: null,
      clientEnabled: true,
    });
    expect(two.client!.app!.theme).toEqual({
      uneditable: "several",
      paths: ["src/app.css", "src/other.css"],
    });
  });

  it("validates the internal stylesheet root but projects only authored stylesheet paths", async () => {
    const source = await starterSnapshot();
    const facts = composeProjectAgentAttachmentFacts({
      source,
      publication: publication(HEAD, ["@karst/internal/css-entry.css", "src/app.css"]),
      clientEnabled: true,
    });

    expect(facts.client?.importedStylesheetPaths).toEqual(["src/app.css"]);
  });

  /** The empty starter plus `extra` source files, the last padded so the source totals `bytes`. */
  /**
   * The empty starter's source extended to `count` files, the last padded so the source totals
   * `bytes`.
   */
  async function sizedSnapshot(count: number, bytes: number) {
    const source = await starterSnapshot();
    const texts = source.files.map((file) => ({
      path: file.path,
      text: new TextDecoder().decode(file.bytes),
    }));
    for (let index = texts.length; index < count; index++)
      texts.push({ path: `src/extra${index}.ts`, text: `export const extra${index} = true;\n` });
    const total = texts.reduce((sum, file) => sum + new TextEncoder().encode(file.text).length, 0);
    texts.at(-1)!.text += "/".repeat(bytes - total);
    const files = await Promise.all(
      texts.map(async ({ path, text }) => {
        const encoded = new TextEncoder().encode(text);
        return Object.freeze({
          path,
          bytes: encoded,
          contentHash: await sourceContentHash(encoded),
        });
      }),
    );
    return Object.freeze({ ...source, files: Object.freeze(files) });
  }
  const compose = (source: ComposeProjectAgentAttachmentFactsInput["source"]) =>
    composeProjectAgentAttachmentFacts({
      source,
      publication: publication(),
      clientEnabled: true,
    });

  it("inlines accepted source of at most 5 files and 4096 bytes, whatever its origin", async () => {
    const atLimit = await sizedSnapshot(5, 4096);
    expect(atLimit.files).toHaveLength(5);
    expect(compose(atLimit).inlineSource?.files.map((file) => file.path)).toEqual(
      atLimit.files.map((file) => file.path),
    );
    expect(compose(await sizedSnapshot(5, 4097)).inlineSource).toBeNull();
    expect(compose(await sizedSnapshot(6, 3000)).inlineSource).toBeNull();
  });

  it("inlines the five files of the empty starter", async () => {
    const source = await starterSnapshot();
    expect(source.files).toHaveLength(5);
    expect(compose(source).inlineSource?.files).toHaveLength(5);
  });

  it("inlines an edited small project", async () => {
    const source = await starterSnapshot();
    const app = source.files.find((file) => file.path === "src/app.tsx")!;
    const changedBytes = new TextEncoder().encode(`${new TextDecoder().decode(app.bytes)}\n`);
    const changed = Object.freeze({
      ...source,
      files: Object.freeze(
        source.files.map((file) =>
          file.path === app.path
            ? Object.freeze({ ...file, bytes: changedBytes, contentHash: DIGEST })
            : file,
        ),
      ),
    });
    expect(
      compose(changed).inlineSource?.files.find((file) => file.path === app.path)?.source,
    ).toBe(new TextDecoder().decode(changedBytes));
  });

  it("does not inline the UI Demo starter", async () => {
    expect(compose(await starterSnapshot("ui-demo")).inlineSource).toBeNull();
  });

  it("composes the same facts on each fresh attachment", async () => {
    const source = await starterSnapshot();
    expect(compose(source)).toEqual(compose(source));
  });

  it("does not decode source that is too large to inline", async () => {
    const source = await sizedSnapshot(5, 3000);
    const bytes = Uint8Array.from([0xff]);
    const binary = Object.freeze({
      path: "src/binary.ts",
      bytes,
      contentHash: await sourceContentHash(bytes),
    });
    expect(
      compose(Object.freeze({ ...source, files: Object.freeze([...source.files, binary]) }))
        .inlineSource,
    ).toBeNull();
  });

  it.each([
    { sessionId: "other-session" },
    { walEpoch: "other-epoch" },
    { seq: HEAD.seq + 1 },
    { projectId: `npr2_b3:${"3".repeat(32)}` as const },
  ])(
    "refuses source and publication metadata from different accepted heads: %j",
    async (difference) => {
      const other = Object.freeze({ ...HEAD, ...difference });
      const source = await starterSnapshot();
      expect(() =>
        composeProjectAgentAttachmentFacts({
          source,
          publication: publication(other),
          clientEnabled: true,
        }),
      ).toThrow(/different accepted heads/u);
    },
  );

  it("refuses publication stylesheet roots absent from accepted source", async () => {
    const source = await starterSnapshot();
    expect(() =>
      composeProjectAgentAttachmentFacts({
        source,
        publication: publication(HEAD, ["src/missing.css"]),
        clientEnabled: true,
      }),
    ).toThrow(/stylesheet roots/u);
  });

  it("derives client absence only from composition capability", async () => {
    const facts = composeProjectAgentAttachmentFacts({
      source: await starterSnapshot(),
      publication: null,
      clientEnabled: false,
    });
    expect(facts.client).toBeNull();
    expect(facts.inlineSource).not.toBeNull();
  });

  it("reports a client capability without inventing absent accepted publication facts", async () => {
    const facts = composeProjectAgentAttachmentFacts({
      source: await starterSnapshot(),
      publication: null,
      clientEnabled: true,
    });
    expect(facts.client).toEqual({
      solidVersion: RELEASE_DIRECT_PACKAGES["solid-js"],
      entryPath: null,
      importedStylesheetPaths: [],
      app: STARTER_APP,
    });
  });
});
