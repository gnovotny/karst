import { beforeAll, describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import {
  currentOwnerCompilerFactsV1,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
} from "../src/project-revision-preparer-join.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import {
  clientRevisionPartitionAuthorityV1,
  type CompileRevisionPorts,
} from "../src/client-revision-core.js";

/** Compiler preparation followed by emission of exactly those prepared inputs. */
async function emitted(
  provider: ReturnType<typeof createProjectOwnerProviderV1>,
  pending: Promise<ColdPreparationOwnerCompileAttemptV1>,
): Promise<ColdPreparationOwnerAttemptV1> {
  const attempt = await pending;
  if (attempt.kind !== "prepared") return attempt;
  return provider.emit(attempt.prepared.facts, attempt.prepared, new AbortController().signal);
}

const E = new TextEncoder();

function context(): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        Object.freeze({
          revision: 1,
          name: `${kind}-project-owner-provider`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
        }),
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

async function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const base = await clientEcosystemBuilderFixture();
  const candidates = new WeakMap<object, EcosystemCandidateIdentityV1>();
  const installedGraphIdentity = hashCanonicalId(
    "b3:",
    E.encode("project-owner-provider-installed-graph"),
  );
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      candidates.set(
        module,
        Object.freeze({
          revision: 1 as const,
          ecosystemCandidateDigest: hashCanonicalId(
            "b3:",
            E.encode(
              JSON.stringify({
                installedGraphIdentity,
                sortedRequestedSpecifiers,
                library: options.libraryHash,
                module: module.hash,
              }),
            ),
          ),
          installedGraphIdentity,
          sortedRequestedSpecifiers,
          baseClientLibraryHash: options.libraryHash as `b3:${string}`,
          ecosystemModuleHash: module.hash as `b3:${string}`,
          ecosystemModuleUrl: module.url,
        }),
      );
      return module;
    },
    {
      library: base.library,
      installedGraphIdentity,
      candidateFor: (
        _options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(module),
    },
  );
}

async function derivedFacts(sources: Readonly<Record<string, string>>) {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: Object.entries(sources).map(([path, source]) => ({
            path,
            kind: "module" as const,
            bytes: E.encode(source),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

/** An import written with an explicit extension and one through a barrel. */
function routedImportSources(label: string): Readonly<Record<string, string>> {
  return {
    "app/main.tsx": [
      'import { query } from "@solidjs/router";',
      'import { load } from "./operations.ts";',
      'import { caption } from "./labels";',
      'export const item = query(load, "item");',
      `export function App(){ return <main>${label} {caption}: {item()}</main>; }`,
    ].join("\n"),
    "app/labels.ts": 'export { caption } from "./caption";',
    "app/caption.ts": 'export const caption = "count";',
    "app/operations.ts": [
      'import { GET } from "@solidjs/web/server-functions";',
      'export const load = GET(async (): Promise<number> => { "use server"; return 7; });',
    ].join("\n"),
  };
}

async function facts(label: string, withAction: boolean) {
  const sources = {
    "app/main.tsx": [
      'import { createMemo } from "solid-js";',
      'import { query, action } from "@solidjs/router";',
      `import { load${withAction ? ", save" : ""} } from "./operations";`,
      'export const item = query(load, "item");',
      ...(withAction ? ['export const saveItem = action(save, "save");'] : []),
      `export function App(){ const value = createMemo(() => item()); return <main>${label}: {value()}</main>; }`,
    ].join("\n"),
    "app/operations.ts": [
      'import { GET } from "@solidjs/web/server-functions";',
      'export const load = GET(async (): Promise<number> => { "use server"; return 7; });',
      ...(withAction
        ? ['export async function save(): Promise<number> { "use server"; return 8; }']
        : []),
    ].join("\n"),
  };
  return derivedFacts(sources);
}

describe("cross-file query source recovery", () => {
  let provider: ReturnType<typeof createProjectOwnerProviderV1>;
  beforeAll(async () => {
    provider = createProjectOwnerProviderV1({
      projectId: "project-owner-provider",
      tenantId: "project-owner-provider",
      activationId: hashCanonicalId("b3:", E.encode("project-owner-provider-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      clientPorts: Object.freeze({
        publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
          Object.freeze({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
            ),
          }),
      }),
      preferredModule: "app/main.tsx",
      sourceRosterHead: (projectId) =>
        Object.freeze({
          sessionId: "project-owner-provider",
          walEpoch: "project-owner-provider-v1",
          seq: 0,
          projectId,
        }),
      clientEcosystemBuilder: await ecosystemBuilder(),
    });
  });

  test.each([false, true])(
    "incremental query-source authority matches cold compilation (action: %s)",
    async (withAction) => {
      const signal = new AbortController().signal;
      const before = await facts("before", withAction);
      const opening = await emitted(provider, provider.prepare(before, signal));
      if (opening.kind !== "prepared") throw new Error("opening production failed");
      const prospective = await facts("after", withAction);
      const affectedPaths = ["app/main.tsx", "app/operations.ts"];
      const successor = await emitted(
        provider,
        provider.prepareAffected!(
          {
            beforeFacts: before,
            before: opening.owners,
            prospective,
            affectedPaths,
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              affectedPaths,
              opening.owners.client.entry,
              () => {},
            ),
            observe: () => {},
          },
          signal,
        ),
      );
      const cold = await emitted(provider, provider.prepare(prospective, signal));
      if (successor.kind !== "prepared" || cold.kind !== "prepared") {
        throw new Error("successor production failed");
      }
      expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/operations.ts")).toBe(
        clientRevisionPartitionAuthorityV1(cold.owners.client, "app/operations.ts"),
      );
      expect(successor.owners.client.artifactAuthorityId).toBe(
        cold.owners.client.artifactAuthorityId,
      );
      expect(successor.owners.client.manifest.authorityId).toBe(
        cold.owners.client.manifest.authorityId,
      );
    },
    30_000,
  );

  test("the warm import join keys rows by the routed manifest specifier, as cold compilation does", async () => {
    const signal = new AbortController().signal;
    const before = await derivedFacts(routedImportSources("before"));
    const opening = await emitted(provider, provider.prepare(before, signal));
    if (opening.kind !== "prepared") throw new Error("opening production failed");
    const prospective = await derivedFacts(routedImportSources("after"));
    const affectedPaths = ["app/main.tsx"];
    const currentCompilerFacts = currentOwnerCompilerFactsV1(
      prospective,
      affectedPaths,
      opening.owners.client.entry,
      () => {},
    );
    // Rows join at the exact path of their module; the barrel's `caption` joins at its declaring module.
    const owner = currentCompilerFacts[0]!.client!;
    expect(owner.ownerProject.files[0]!.imports.map((row) => row.specifier).sort()).toEqual([
      "./caption.ts",
      "./operations.ts",
      "@solidjs/router",
    ]);
    expect(
      owner.ownerCompilation.resolvedProjectSpecifiers.map((row) => [
        row.routedSpecifier,
        row.targetPath,
        row.exports.map((target) => target.authored),
      ]),
    ).toEqual([
      ["./caption.ts", "app/caption.ts", ["caption"]],
      ["./labels.ts", "app/labels.ts", []],
      ["./operations.ts", "app/operations.ts", ["load"]],
    ]);
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts,
          observe: () => {},
        },
        signal,
      ),
    );
    const cold = await emitted(provider, provider.prepare(prospective, signal));
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("successor production failed");
    }
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.client.manifest.authorityId).toBe(
      cold.owners.client.manifest.authorityId,
    );
  }, 30_000);
});
