/**
 * Environment reads at the gate: client code reading `process`
 * refuses KST_CLIENT_READS_PROCESS on every executor, a strict-interpreted module reading it or `import.meta.env`
 * refuses KST_STRICT_MODULE_READS_ENV,
 * and both refuse during preparation, from the complete project, cold and warm. Which references
 * are client code is covered below the gate (`nf-transform/test/client-process-placement.test.ts`).
 */
import { asReleaseImageId } from "@karst/atlas";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { hashCanonicalId } from "@karst/crypto";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { beforeAll, describe, expect, test } from "vitest";

import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import { currentOwnerCompilerFactsV1 } from "../src/project-revision-preparer-join.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";

const E = new TextEncoder();

/** The fixture builder, naming the installed candidate that emission persists. */
async function installedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const base = await clientEcosystemBuilderFixture();
  const installedGraphIdentity = `b3:${"a".repeat(32)}` as const;
  return Object.assign((options: Parameters<EcosystemBundleBuilder>[0]) => base(options), {
    library: base.library,
    installedGraphIdentity,
    candidateFor(
      options: Parameters<EcosystemBundleBuilder>[0],
      module: Awaited<ReturnType<EcosystemBundleBuilder>>,
    ) {
      return {
        revision: 1 as const,
        installedGraphIdentity,
        ecosystemCandidateDigest: hashCanonicalId("b3:", E.encode(module.hash)),
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        ecosystemModuleHash: module.hash as `b3:${string}`,
        ecosystemModuleUrl: module.url,
      };
    },
  });
}

async function factsOf(files: Readonly<Record<string, string>>, routing?: RoutingConfigurationV1) {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
    });
  const derivationContext = resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...(routing === undefined ? {} : { routing }),
    },
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: Object.entries(files).map(([path, text]) => ({
            path,
            kind: "module" as const,
            bytes: E.encode(text),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext,
      },
      new AbortController().signal,
    )
  ).facts;
}

const APP =
  'import { read } from "./ops";\nexport default function App() { return <button onClick={() => read()}>Go</button>; }\n';

describe("environment reads at the gate", () => {
  let provider: ReturnType<typeof createProjectOwnerProviderV1>;
  const prepare = async (
    files: Readonly<Record<string, string>>,
    routing?: RoutingConfigurationV1,
  ) => provider.prepare(await factsOf(files, routing), new AbortController().signal);

  beforeAll(async () => {
    provider = createProjectOwnerProviderV1({
      projectId: "environment-reads",
      tenantId: "environment-reads",
      activationId: `b3:${"a".repeat(64)}`,
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "src/App.tsx",
      clientEcosystemBuilder: await installedEcosystemBuilder(),
      clientPorts: {
        publish: async (modules) => ({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
          ),
        }),
      },
      sourceRosterHead: (projectId) => ({
        sessionId: "environment-reads",
        walEpoch: "epoch",
        seq: 1,
        projectId,
      }),
    });
  });

  // Without this refusal emission refuses the call KST_AMBIENT_AUTHORITY_FORBIDDEN and holds the read as a system fault.
  test.each([
    ["a call", 'export function read() { return String(process.env.API_KEY ?? ""); }', "read"],
    [
      "a module-scope read",
      'const key = process.env.API_KEY;\nexport function read() { return key === undefined ? "" : "set"; }',
      "key",
    ],
  ])(
    "a strict-interpreted server module refuses KST_STRICT_MODULE_READS_ENV for %s",
    { timeout: 30_000 },
    async (_name, body, declaration) => {
      expect(
        await prepare({
          "src/App.tsx": APP,
          "src/ops.ts": `"use server";\n"use interpreter";\n"use strict-profile";\n${body}\n`,
        }),
      ).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_STRICT_MODULE_READS_ENV",
            fault: "user",
            file: "src/ops.ts",
            repair: {
              id: "remove-strict-environment-read",
              params: { modulePath: "src/ops.ts", form: "process", declaration },
            },
          }),
        ],
      });
    },
  );

  test("a strict-interpreted server module refuses KST_STRICT_MODULE_IMPORTS_TRANSACTION for transaction", async () => {
    const facts = await factsOf({
      "src/App.tsx": APP,
      "src/schema.ts":
        'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      "src/ops.ts":
        '"use server";\n"use interpreter";\n"use strict-profile";\nimport { transaction } from "karst/db";\nfunction save() { return 1; }\nexport function read() { return transaction(save); }\n',
    });
    const signal = new AbortController().signal;
    const prepared = await provider.prepare(facts, signal);
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    await expect(provider.emit(facts, prepared.prepared, signal)).rejects.toMatchObject({
      code: "KST_STRICT_MODULE_IMPORTS_TRANSACTION",
      repair: { id: "remove-strict-transaction", params: { module: "src/ops.ts" } },
    });
  }, 60_000);

  // `PUBLIC_` names included. The interpreter would otherwise refuse KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`.
  test.each([
    [
      "server",
      {
        "src/App.tsx": APP,
        "src/ops.ts":
          '"use server";\n"use interpreter";\n"use strict-profile";\nexport function read() { return import.meta.env.PUBLIC_DOCS_URL ?? ""; }\n',
      },
      "src/ops.ts",
      "read",
    ],
    [
      "client",
      {
        "src/App.tsx":
          '"use interpreter";\n"use strict-profile";\nexport default function App() { return <a href={import.meta.env.PUBLIC_DOCS_URL}>Docs</a>; }\n',
      },
      "src/App.tsx",
      "App",
    ],
  ] as const)(
    "a strict-interpreted %s module refuses KST_STRICT_MODULE_READS_ENV for import.meta.env",
    { timeout: 30_000 },
    async (_side, files, file, declaration) => {
      expect(await prepare(files)).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_STRICT_MODULE_READS_ENV",
            fault: "user",
            file,
            repair: {
              id: "remove-strict-environment-read",
              params: { modulePath: file, form: "import.meta.env", declaration },
            },
          }),
        ],
      });
    },
  );

  // The interpreted client would otherwise refuse KST_EXECUTION_PROFILE_UNSUPPORTED `unknown-global`; the compiled
  // client has no check of its own (#1193).
  test.each(["esm", "interpreter"])(
    "a %s client component refuses KST_CLIENT_READS_PROCESS",
    { timeout: 30_000 },
    async (executor) => {
      expect(
        await prepare({
          "src/App.tsx": `"use ${executor}";\nexport default function App() { return <a href={process.env.DOCS_URL}>Docs</a>; }\n`,
        }),
      ).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_CLIENT_READS_PROCESS",
            fault: "user",
            file: "src/App.tsx",
            repair: {
              id: "move-process-read",
              params: { modulePath: "src/App.tsx", form: "process", declaration: "App" },
            },
          }),
        ],
      });
    },
  );

  // Under `delivery.ssr` the client component renders in the worker, whose global object holds the
  // live `process`. Each alias spelling is proven below the gate
  // (`nf-transform/test/client-process-placement.test.ts`); this row proves the gate refuses one.
  test.each([["an assertion", "const v = (globalThis as any).process.env.SECRET;"]])(
    "a client component reading process through %s refuses KST_CLIENT_READS_PROCESS",
    { timeout: 30_000 },
    async (_name, read) => {
      expect(
        await prepare({
          "src/App.tsx": `export default function App() { ${read} return <p>{v}</p>; }\n`,
        }),
      ).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({ code: "KST_CLIENT_READS_PROCESS", file: "src/App.tsx" }),
        ],
      });
    },
  );

  test(
    "a helper that client code reaches through import() refuses KST_CLIENT_READS_PROCESS",
    { timeout: 30_000 },
    async () => {
      expect(
        await prepare({
          "src/env.ts": 'export function secret() { return process.env.SECRET ?? ""; }\n',
          "src/ops.ts":
            'import { secret } from "./env";\nexport async function read() { "use server"; return secret(); }\n',
          "src/App.tsx": [
            'import { createResource } from "solid-js";',
            'import { read } from "./ops";',
            "export default function App() {",
            '  const [v] = createResource(async () => (await import("./env")).secret());',
            "  return <button onClick={() => read()}>{v()}</button>;",
            "}",
          ].join("\n"),
        }),
      ).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_CLIENT_READS_PROCESS",
            file: "src/env.ts",
            repair: {
              id: "move-process-read",
              params: { modulePath: "src/env.ts", form: "process", declaration: "secret" },
            },
          }),
        ],
      });
    },
  );

  test(
    "admits server function bodies, HTTP handlers and modules only server code loads",
    { timeout: 30_000 },
    async () => {
      expect(
        await prepare(
          {
            "src/App.tsx": APP,
            "src/ops.ts":
              'export async function read() { "use server"; return process.env.HOOK_SECRET ?? ""; }\n',
            "src/routes/api/hook.ts": [
              'import { signingKey } from "../../lib/keys";',
              "const fallback = process.env.FALLBACK;",
              "export async function POST() { return new Response(process.env.HOOK_SECRET ?? fallback ?? signingKey()); }",
            ].join("\n"),
            "src/lib/keys.ts":
              'export function signingKey() { return process.env.SIGNING_KEY ?? ""; }\n',
          },
          { directory: "src/routes", pages: "explicit" },
        ),
      ).toMatchObject({ kind: "prepared" });
    },
  );

  test(
    "a warm edit refuses a read in an unchanged module that the edit makes client code",
    { timeout: 60_000 },
    async () => {
      const opening = {
        "src/App.tsx": APP,
        "src/ops.ts":
          '"use server";\nimport { stripeKey } from "./stripe";\nexport async function read() { return stripeKey(); }\n',
        "src/stripe.ts":
          'const key = process.env.STRIPE_KEY ?? "";\nexport function stripeKey() { return key; }\n',
      };
      const beforeFacts = await factsOf(opening);
      const prepared = await provider.prepare(beforeFacts, new AbortController().signal);
      if (prepared.kind !== "prepared")
        throw new Error(`opening was not prepared: ${JSON.stringify(prepared)}`);
      const emitted = await provider.emit(
        beforeFacts,
        prepared.prepared,
        new AbortController().signal,
      );
      if (emitted.kind !== "prepared")
        throw new Error(`opening was not emitted: ${JSON.stringify(emitted)}`);
      const app =
        'import { stripeKey } from "./stripe";\nexport default function App() { return <p>{stripeKey()}</p>; }\n';
      const prospective = await factsOf({ ...opening, "src/App.tsx": app });
      expect(
        await provider.prepareAffected!(
          {
            beforeFacts,
            before: emitted.owners,
            prospective,
            affectedPaths: ["src/App.tsx"],
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              ["src/App.tsx"],
              emitted.owners.client.entry,
              () => {},
            ),
            observe() {},
          },
          new AbortController().signal,
        ),
      ).toEqual({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_CLIENT_READS_PROCESS",
            file: "src/stripe.ts",
            repair: {
              id: "move-process-read",
              params: { modulePath: "src/stripe.ts", form: "process", declaration: "key" },
            },
          }),
        ],
      });
    },
  );
});
