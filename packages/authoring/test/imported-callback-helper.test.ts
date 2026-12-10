import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import {
  acceptedProjectRevisionIdV2,
  asReleaseImageId,
  sourceCompleteAcceptedTransitionV3,
} from "@karst/atlas";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { CompileRevisionPorts } from "../src/client-revision-core.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
} from "../src/project-revision-preparer.js";
import {
  currentClientEntrySelectionV1,
  currentOwnerCompilerFactsV1,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
} from "../src/project-revision-preparer-join.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";

const E = new TextEncoder();
const D = new TextDecoder();
const SESSION = "imported-callback-helper";
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../client-compiler/test/fixtures/semantic-record-action/src",
);
const fixtureSource = (name: string): string => readFileSync(join(FIXTURE, name), "utf8");
const appSource = `import { action, useAction } from "@solidjs/router";
import { Projects } from "./Projects";
import { seedProjects } from "./operations";

const seed = action(seedProjects, "fixture-seed-projects");

export default function App() {
  const runSeed = useAction(seed);
  return <main>
    <button id="seed-projects" type="button" onClick={async () => { await runSeed(); }}>Seed projects</button>
    <Projects workspaceId="workspace-a" />
  </main>;
}
`;
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

const confirmedRecordActionHelper = `
export function confirmedRecordAction(spec: {
  readonly label: string;
  readonly recordLabel: (row: ProjectRow) => string;
  readonly input: (row: ProjectRow) => ProjectActionInput;
  readonly run: (input: ProjectActionInput) => Promise<void>;
}): ConfirmedRecordAction {
  return {
    label: spec.label,
    capture: (row) => {
      const recordLabel = spec.recordLabel(row);
      const input = spec.input(row);
      return { recordLabel, invoke: () => spec.run(input) };
    },
  };
}
`;
const helperArchiveRecordAction = `  const runArchive = useAction(archive);
  const archiveRecordAction = confirmedRecordAction({
    label: "Archive",
    recordLabel: (row: ProjectRow) => row.name,
    input: (row: ProjectRow) => ({ projectId: row.id }),
    run: async (input: ProjectActionInput) => { await runArchive(input); },
  });
`;

/** Fixture project whose `Projects` record action is built by `helper` in record-actions.ts. */
function projectWithHelper(helper: string): Parameters<typeof deriveColdProjectFacts>[0]["source"] {
  const replaceOnce = (text: string, from: string, to: string): string => {
    if (!text.includes(from)) throw new Error(`fixture anchor missing: ${from}`);
    return text.replace(from, to);
  };
  let projects = fixtureSource("Projects.tsx");
  projects = replaceOnce(
    projects,
    'import { action, query, revalidate } from "@solidjs/router";',
    'import { action, query, revalidate, useAction } from "@solidjs/router";',
  );
  projects = replaceOnce(
    projects,
    'import type { ProjectRow } from "./schema";',
    'import type { ProjectActionInput, ProjectRow } from "./schema";\n' +
      'import { confirmedRecordAction } from "./record-actions";',
  );
  projects = replaceOnce(
    projects,
    "  const view = <main>",
    `${helperArchiveRecordAction}  const view = <main>`,
  );
  projects = replaceOnce(
    projects,
    'presentation="table"',
    'presentation="table"\n          recordAction={archiveRecordAction}',
  );
  const recordActions =
    replaceOnce(
      fixtureSource("record-actions.ts"),
      'import type { ProjectRow } from "./schema";',
      'import type { ProjectActionInput, ProjectRow } from "./schema";',
    ) + helper;
  const text: Record<string, string> = {
    "src/App.tsx": appSource,
    "src/Projects.tsx": projects,
    "src/operations.ts": fixtureSource("operations.ts"),
    "src/record-actions.ts": recordActions,
    "src/record-collection.tsx": fixtureSource("record-collection.tsx"),
    "src/schema.ts": fixtureSource("schema.ts"),
  };
  return {
    revision: 1,
    files: Object.entries(text).map(([path, value]) => ({
      path,
      kind: "module" as const,
      bytes: E.encode(value),
    })),
  };
}

async function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const base = await clientEcosystemBuilderFixture();
  const candidates = new WeakMap<object, EcosystemCandidateIdentityV1>();
  const installedGraphIdentity = id("b3:", `${SESSION}-installed-graph`) as `b3:${string}`;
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

const context = resolvedDerivationContextV1({
  revision: 1,
  admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
  ...(Object.fromEntries(
    [
      "parser-compiler",
      "catalog-contracts",
      "import-resolution",
      "correspondence-impact",
      "claim-extraction",
      "authority-input-derivation",
      "preparation-algorithm",
    ].map((kind) => [
      kind.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
      derivationAuthorityV1({
        revision: 1,
        kind: kind as Parameters<typeof derivationAuthorityV1>[0]["kind"],
        components: [
          { revision: 1, name: `${kind}-fixture`, version: "v1", bytes: E.encode(kind) },
        ],
      }),
    ]),
  ) as unknown as Omit<Parameters<typeof resolvedDerivationContextV1>[0], "revision">),
});

/** Cold facts accepted at seq 0 of this test's session. */
async function material(files: Parameters<typeof deriveColdProjectFacts>[0]["source"]): Promise<{
  accepted: ColdAcceptedMaterial;
  facts: Awaited<ReturnType<typeof deriveColdProjectFacts>>["facts"];
}> {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: files,
      assets,
      derivationContext: context,
    },
    new AbortController().signal,
  );
  const head = {
    sessionId: SESSION,
    walEpoch: "wal",
    seq: 0,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const roster = deriveAuthoredSiteRoster(result.facts.derived, head);
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: context.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: { rosterId: roster.rosterId, lineageWitnessIds: [] },
  });
  return {
    accepted: {
      accepted,
      source: result.facts.source.source,
      assets: result.facts.assets.complete,
      normalized: result.facts.normalized,
    },
    facts: result.facts,
  };
}

function provider(value: ColdAcceptedMaterial): ColdFactProvider {
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => value.accepted,
    loadAccepted: async () => ({ kind: "loaded", material: value }),
    loadAcceptedTransitionAuthority: async () => ({
      kind: "loaded",
      authority: {
        accepted: value.accepted,
        transition: sourceCompleteAcceptedTransitionV3({
          revision: 3,
          kind: "opening",
          from: null,
          to: {
            head: value.accepted.head,
            acceptedRevisionId: value.accepted.acceptedRevisionId,
            sourceManifestId: value.accepted.sourceManifestId,
            projectAssetManifestId: value.accepted.projectAssetManifestId,
            normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
          },
        }),
      },
    }),
  };
}

/** Compiler preparation followed by emission of exactly those prepared inputs. */
async function emitted(
  owners: ReturnType<typeof createProjectOwnerProviderV1>,
  pending: Promise<ColdPreparationOwnerCompileAttemptV1>,
): Promise<ColdPreparationOwnerAttemptV1> {
  const prepared = await pending;
  if (prepared.kind !== "prepared") return prepared;
  return owners.emit(prepared.prepared.facts, prepared.prepared, new AbortController().signal);
}

type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];

/**
 * Accepted seq-0 project plus warm owner preparation of one-file source edits.
 * Each successor's roster head is the prepared authored-site transition's
 * next head, as the session assigns it.
 */
async function warmHarness(files: ProjectSource) {
  const initial = await material(files);
  const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: initial.accepted.accepted,
      derivationContext: context,
    },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  const heads = new Map<string, ColdAcceptedMaterial["accepted"]["head"]>([
    [initial.accepted.accepted.head.projectId, initial.accepted.accepted.head],
  ]);
  const owners = createProjectOwnerProviderV1({
    projectId: SESSION,
    tenantId: SESSION,
    activationId: id("b3:", `${SESSION}-activation`),
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "src/App.tsx",
    clientPorts: Object.freeze({
      publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
        Object.freeze({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
          ),
        }),
    }),
    sourceRosterHead: (projectId) => {
      const head = heads.get(projectId);
      if (head === undefined) throw new Error(`no source-roster head for ${projectId}`);
      return head;
    },
    clientEcosystemBuilder: await ecosystemBuilder(),
  });
  const initialOwners = await emitted(
    owners,
    owners.prepare(initial.facts, new AbortController().signal),
  );
  if (initialOwners.kind !== "prepared")
    throw new Error(`initial owner preparation ${initialOwners.kind}`);

  return async (path: string, edit: (text: string) => string) => {
    const file = initial.accepted.source.files.find((row) => row.path === path)!;
    const attempt = await preparer.prepare(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: {
              acceptedRevisionId: initial.accepted.accepted.acceptedRevisionId,
              acceptedRecordId: initial.accepted.accepted.acceptedRecordId,
            },
            head: initial.accepted.accepted.head,
            derivationContextId: context.id,
          },
          changes: [
            {
              operation: "replace-source-unit",
              path,
              expectedContentHash: await sourceContentHash(file.bytes),
              source: E.encode(edit(D.decode(file.bytes))),
            },
          ],
        },
        derivationContext: context,
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    if (attempt.kind !== "prepared") throw new Error(`source edit preparation ${attempt.kind}`);
    if (attempt.prepared.authoredSites === undefined) {
      throw new Error("source edit lacks its authored-site transition");
    }
    const prospective = attempt.prepared.facts;
    heads.set(
      prospective.normalized.revision.normalizedProjectRevisionId,
      attempt.prepared.authoredSites.nextRoster.head,
    );
    const entry = currentClientEntrySelectionV1(
      initial.facts,
      prospective,
      prospective.impact.affectedPaths,
      initialOwners.owners.client,
      () => {},
    );
    const warm = () =>
      emitted(
        owners,
        owners.prepareAffected!(
          {
            beforeFacts: initial.facts,
            before: initialOwners.owners,
            prospective,
            affectedPaths: entry.affectedPaths,
            currentEntryChanged: entry.changed,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              entry.affectedPaths,
              entry.entry,
              () => {},
            ),
            observe: () => {},
          },
          new AbortController().signal,
        ),
      );
    return { impact: prospective.impact, warm };
  };
}

describe("imported callback helper warm edit", () => {
  it(
    "schedules the caller of an edited helper for warm owner preparation",
    { timeout: 300_000 },
    async () => {
      const edit = await warmHarness(projectWithHelper(confirmedRecordActionHelper));
      const awaited = await edit("src/record-actions.ts", (text) =>
        text.replace(
          confirmedRecordActionHelper,
          confirmedRecordActionHelper.replace(
            "invoke: () => spec.run(input)",
            "invoke: async () => { await spec.run(input); }",
          ),
        ),
      );
      // The existing import edge schedules the caller; no new edge is needed.
      expect(awaited.impact.changedPaths).toEqual(["src/record-actions.ts"]);
      expect(awaited.impact.affectedPaths).toContain("src/Projects.tsx");
      expect((await awaited.warm()).kind).toBe("prepared");
    },
  );

  it(
    "prepares warm owners for an unrelated client-module edit without the helper",
    {
      timeout: 300_000,
    },
    async () => {
      const fixture: ProjectSource = {
        revision: 1,
        files: [
          ...[
            "Projects.tsx",
            "operations.ts",
            "record-actions.ts",
            "record-collection.tsx",
            "schema.ts",
          ].map((name) => ({
            path: `src/${name}`,
            kind: "module" as const,
            bytes: E.encode(fixtureSource(name)),
          })),
          { path: "src/App.tsx", kind: "module" as const, bytes: E.encode(appSource) },
        ],
      };
      const edited = await (
        await warmHarness(fixture)
      )("src/record-collection.tsx", (text) => {
        const next = text.replace('<th scope="col">Action</th>', '<th scope="col">Actions</th>');
        if (next === text) throw new Error("record-collection edit anchor missing");
        return next;
      });
      expect((await edited.warm()).kind).toBe("prepared");
    },
  );
});
