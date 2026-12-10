/**
 * The host's attachment support for interpreted declarations (`acceptedAttachmentSupport`,
 * `project-revision-preparer-join.ts`) on a real preparation, acceptance and delivery: answers are
 * computed only when a query asks, once per accepted revision's client owner; a mixed base answers
 * each declaration from its own executor's provider; interpreted answers stay behind the
 * `interpreted` option until interpreted admission opens; hooks off computes nothing.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId, type FinalProjectHeadRefV2 } from "@karst/atlas";
import { sourceContentHash } from "@karst/nf-transform";

import { SolidCatalogSurface } from "../src/solid-catalog-surface.js";
import { createFileAcceptedProjectHistory } from "../src/accepted-project-history/file-composition.js";
import { createAcceptedHistoryPreparationAdaptersV1 } from "../src/accepted-project-history/history.js";
import {
  clientRevisionApplicationClientV1,
  clientRevisionAttachmentSupportV1,
  materializeClientRevisionPublicationOwnerV1,
  type CompileRevisionPorts,
} from "../src/client-revision-core.js";
import type { SourceUnitChangeV1 } from "../src/project-source-change.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import { createProjectRevisionPreparer } from "../src/project-revision-preparer-join.js";
import { createProjectAuthoringSessionFifo } from "../src/project-authoring-session.js";
import {
  createProjectAuthoring,
  type FinalProjectAuthoringRequestV1,
  type FinalProjectDeliveryBuilderV1,
} from "../src/project-authoring.js";
import type { FinalAuthoringPolicyAuthorityV1 } from "../src/authoring-policy.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type {
  DerivationAuthorityKindV1,
  ResolvedDerivationContextV1,
} from "../src/project-revision-values.js";
import {
  claimEcosystemBuilder,
  checkerSelectionOwner,
  E,
  PROFILE,
  t3jStyleProvider,
  t5cEcosystemCandidateArtifactBytes,
  useInstalledCheckerFixture,
} from "./project-preparation-fixture.js";

useInstalledCheckerFixture();

type ClientOwner = Parameters<typeof clientRevisionApplicationClientV1>[0];

const ANSWER = "attachment-support.interpreted.answer";

function baseContext(attachmentHooks: boolean): ResolvedDerivationContextV1 {
  const authority = <K extends DerivationAuthorityKindV1>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: `${kind}-t4`, version: "v1", bytes: E.encode(kind) }],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      candidateDiscoveryMode: "nf" as const,
      ssr: false,
      defaultExecutor: Object.freeze({ client: "interpreter" as const, server: "esm" as const }),
      ...(attachmentHooks ? { attachmentHooks: true as const } : {}),
    }),
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

/** `App` interpreted (the default executor), `Panel` compiled (`"use esm"`). */
const MAIN = (label: string) =>
  `import { Panel } from "./panel";\nexport default function App() { return <main><h1>${label}</h1><b>x</b><Panel /></main>; }\n`;
const PANEL = `"use esm";\nexport function Panel() { return <section><i>p</i><em>q</em></section>; }\n`;

function source(label = "Title") {
  const module = (path: string, text: string) =>
    Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([module("app/main.tsx", MAIN(label)), module("app/panel.tsx", PANEL)]),
  });
}

/** Run `work` counting the named work counts (the counting test port). */
async function counted<T>(counts: Map<string, number>, work: () => Promise<T>): Promise<T> {
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = global.__karstWorkSinkV1;
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => {},
    mark: () => {},
  };
  try {
    return await work();
  } finally {
    if (previous === undefined) delete global.__karstWorkSinkV1;
    else global.__karstWorkSinkV1 = previous;
  }
}

/**
 * `onCommitted` runs when history accepts a revision, before its preparation settles: the moment
 * serving can promote it and a page's snapshot can ask for its attachments.
 */
async function harness(
  root: string,
  attachmentHooks: boolean,
  onCommitted?: (preparation: ReturnType<typeof createProjectRevisionPreparer>) => void,
) {
  const { history } = createFileAcceptedProjectHistory(root, {
    sessionId: "t4",
    walEpoch: "t4-epoch",
    mode: "serving",
  });
  const recovered = await history.recover();
  if (recovered.kind !== "recovered") throw new Error(JSON.stringify(recovered));
  const installedChecker = checkerSelectionOwner();
  const adapters = createAcceptedHistoryPreparationAdaptersV1(history);
  const style = t3jStyleProvider({
    async loadAccepted(occurrence, signal) {
      const accepted = history.accepted();
      const loaded =
        accepted !== null && accepted.acceptedRevisionId === occurrence.acceptedRevisionId
          ? await adapters.recovery.loadStyle(accepted, signal)
          : undefined;
      if (loaded?.kind === "loaded") return loaded;
      return {
        kind: "held" as const,
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system" as const,
            message: "accepted style material is unavailable",
            repair: { id: "report-system-fault", params: { component: "t4-test" } },
          },
        ] as const,
      };
    },
  });
  const nextRosterHead = async (
    projectId: FinalProjectHeadRefV2["projectId"],
  ): Promise<FinalProjectHeadRefV2> => {
    const accepted = history.accepted();
    if (accepted !== null)
      return Object.freeze({ ...accepted.head, seq: accepted.head.seq + 1, projectId });
    const attempt = await history.checkpoint();
    if (attempt.kind !== "checkpoint") throw new Error("opening history checkpoint required");
    return Object.freeze({
      sessionId: attempt.checkpoint.sessionId,
      walEpoch: attempt.checkpoint.walEpoch,
      seq: 0,
      projectId,
    });
  };
  const owners = createProjectOwnerProviderV1({
    projectId: "t4",
    tenantId: "t4",
    activationId: hashCanonicalId("b3:", E.encode("t4-activation")),
    linkedProfile: PROFILE,
    clientPorts: Object.freeze({
      publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
        Object.freeze({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", Uint8Array.from(Buffer.concat(modules.map((m) => m.bytes)))),
          ),
        }),
    }),
    preferredModule: "app/main.tsx",
    sourceRosterHead: nextRosterHead,
    clientEcosystemBuilder: await claimEcosystemBuilder(undefined, installedChecker, {
      name: "a",
      specifiers: [],
    }),
  });
  const preparation = createProjectRevisionPreparer({
    installedChecker: installedChecker.backendSelector,
    facts: adapters.facts,
    owners,
    solidCatalog: SolidCatalogSurface.open(),
    style: style.provider,
    recovery: adapters.recovery,
  });
  const artifacts = new Map<
    string,
    readonly { readonly id: string; readonly bytes: Uint8Array }[]
  >();
  const BROWSER = E.encode("t4-browser-shell");
  const SERVING = E.encode("t4-serving-contract");
  // Delivery materializes the client publication, as the project delivery adapter does.
  const delivery: FinalProjectDeliveryBuilderV1 = Object.freeze({
    async build({
      prepared,
      occurrence,
      sourceTarget,
    }: Parameters<FinalProjectDeliveryBuilderV1["build"]>[0]) {
      const owned = preparation.preparedHandoff(prepared)!.facts.ownerOutputs;
      const client = await materializeClientRevisionPublicationOwnerV1(owned.client);
      const ecosystem = owned.client.ecosystem;
      artifacts.set(prepared.preparedId, [
        ...(client.cold === undefined ? [] : [{ id: client.cold.hash, bytes: client.cold.bytes }]),
        { id: owned.server.artifactAuthorityId, bytes: owned.server.artifactBytes },
        ...(ecosystem === undefined
          ? []
          : [
              {
                id: ecosystem.identity.ecosystemCandidateDigest,
                bytes: t5cEcosystemCandidateArtifactBytes({
                  ...ecosystem.identity,
                  module: ecosystem.module,
                }),
              },
              { id: ecosystem.module.hash, bytes: ecosystem.module.bytes },
              { id: ecosystem.library.hash, bytes: ecosystem.library.bytes },
            ]),
        { id: hashCanonicalId("b3:", BROWSER), bytes: BROWSER },
        { id: hashCanonicalId("b3:", SERVING), bytes: SERVING },
      ]);
      return Object.freeze({
        revision: 4 as const,
        head: occurrence.head,
        sourceManifestId: occurrence.sourceManifestId,
        projectAssetManifestId: occurrence.projectAssetManifestId,
        content: Object.freeze({
          kind: "install-required" as const,
          expectedWorkspaceRevision: null,
        }),
        normalizedProjectRevisionId: occurrence.normalizedProjectRevisionId,
        sourceTarget,
        clientArtifactId: client.compilerExecutionId,
        libraryModuleIds: client.cold === undefined ? [] : [client.cold.hash as `b3:${string}`],
        serverArtifactId: owned.server.artifactAuthorityId,
        ...(prepared.ecosystem === undefined ? {} : { ecosystem: prepared.ecosystem }),
        ...(prepared.style === undefined
          ? {}
          : {
              style: Object.freeze({
                acceptedStyleStateId: prepared.style.acceptedStyleStateId,
                styleArtifactId: prepared.style.artifactId,
              }),
            }),
        browserShellRuntimeId: hashCanonicalId("b3:", BROWSER),
        servingContractId: hashCanonicalId("b3:", SERVING),
      });
    },
    artifacts: ({ prepared }: Parameters<FinalProjectDeliveryBuilderV1["artifacts"]>[0]) =>
      artifacts.get(prepared.preparedId)!,
  });
  const policy: FinalAuthoringPolicyAuthorityV1 = Object.freeze({
    revision: 1,
    gateRuleEpoch: "gate-rules/t4/1",
    policyContextId: hashCanonicalId("b3:", E.encode("t4-policy")),
    evaluate: () => Object.freeze({ outcome: "allow" as const }),
  });
  const authoring = createProjectAuthoringSessionFifo().bindProjectAuthoring(
    createProjectAuthoring({
      history: new Proxy(history, {
        get(target, key) {
          if (key === "commit" && onCommitted !== undefined)
            return async (...args: Parameters<typeof history.commit>) => {
              const committed = await target.commit(...args);
              if (committed.kind === "accepted") onCommitted(preparation);
              return committed;
            };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as never,
      preparation,
      policy,
      delivery,
    }),
  );
  const signal = new AbortController().signal;
  const context = () => installedChecker.select(baseContext(attachmentHooks)).context;
  /** Assess, commit and deliver one request; returns the accepted revision. */
  const accept = async (request: FinalProjectAuthoringRequestV1) => {
    const assessed = await authoring.assess(request, signal);
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const owner = preparation.preparedHandoff(assessed.candidate.prepared)!.facts.ownerOutputs
      .client as ClientOwner;
    const committed = await authoring.commit(assessed.candidate, undefined, signal, "agent");
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const intent = committed.accepted.deliveryIntentId;
    if (intent !== undefined) {
      await history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: intent,
      });
    }
    return { accepted: committed.accepted, owner };
  };
  const open = () =>
    accept({
      kind: "project-opening",
      source: source(),
      assets: { revision: 1, assets: [] },
      derivationContext: context(),
    });
  /** Replace `app/main.tsx` with `MAIN(label)`. */
  const edit = async (label: string) => {
    const accepted = history.accepted()!;
    const loaded = await history.loadAcceptedRevision(accepted);
    if (loaded.kind !== "loaded") throw new Error(loaded.kind);
    const prior = loaded.material.source.files.find((file) => file.path === "app/main.tsx")!;
    const derivationContext = context();
    return accept({
      kind: "project-source",
      change: Object.freeze({
        kind: "source-change" as const,
        version: 1 as const,
        basis: Object.freeze({
          revision: 3 as const,
          accepted: Object.freeze({
            acceptedRevisionId: accepted.acceptedRevisionId,
            acceptedRecordId: accepted.acceptedRecordId,
          }),
          head: accepted.head,
          derivationContextId: derivationContext.id,
        }),
        changes: Object.freeze<[SourceUnitChangeV1]>([
          {
            operation: "replace-source-unit",
            path: "app/main.tsx",
            expectedContentHash: await sourceContentHash(prior.bytes),
            source: E.encode(MAIN(label)),
          },
        ]),
      }),
      derivationContext,
    });
  };
  return { history, preparation, open, edit };
}

/**
 * The refs the cases query, read from the accepted revision's client owner: `App`'s declaration and
 * its `b` from the interpreted record's site rows; `Panel`'s `em` (its last element) from the
 * compiled table.
 */
function siteRefs(owner: ClientOwner) {
  const record = clientRevisionApplicationClientV1(owner)!;
  const rows = record.units.get("app/main.tsx")!.unit.sites;
  const app = rows.find(
    (row) => row.ref.container.kind === "module" && row.kind === "declaration",
  )!;
  const b = rows.find(
    (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "b",
  )!;
  const [panel] = [...clientRevisionAttachmentSupportV1(owner).values()];
  const em = panel!.anchors.find(
    (row) => "placement" in row.after && row.after.placement === "parent-tail",
  )!;
  return { app: app.ref, b: b.ref, em: em.ref };
}

describe("interpreted attachment support at the join", () => {
  test("is computed only on query, once per accepted revision, each declaration by its executor", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t4-join-"));
    const counts = new Map<string, number>();
    try {
      // What a page asking at commit finds: support of the revision just accepted.
      let atCommit: unknown = "unread";
      const h = await harness(root, true, (preparation) => {
        atCommit = preparation.acceptedAttachmentSupport(h.history.accepted()!);
      });
      // Acceptance and delivery compute no answer.
      const { accepted: first, owner } = await counted(counts, () => h.open());
      expect(counts.get(ANSWER) ?? 0).toBe(0);

      const support = h.preparation.acceptedAttachmentSupport(first)!;
      expect(h.preparation.acceptedAttachmentSupport(first)).toBe(support);
      // The opening too is answered from its commit on.
      expect(atCommit).toBe(support);
      const sites = siteRefs(owner);
      // Interpreted `App`: answered by the interpreted provider.
      const answered = await counted(counts, async () => {
        const b = support.anchor(sites.b);
        support.scope(sites.b);
        support.anchor(sites.b);
        return b;
      });
      expect(answered).toMatchObject({
        host: sites.app,
        before: { placement: "static-sibling" },
        after: { placement: "static-sibling" },
      });
      expect(counts.get(ANSWER)).toBe(1);
      // Compiled `Panel`: answered from its table.
      expect(support.anchor(sites.em)).toMatchObject({ after: { placement: "parent-tail" } });
      expect(counts.get(ANSWER)).toBe(1);

      // A second revision gets its own answers; the first revision's facts are dropped.
      const { accepted: second, owner: nextOwner } = await counted(counts, () => h.edit("Renamed"));
      expect(counts.get(ANSWER)).toBe(1);
      expect(h.preparation.acceptedAttachmentSupport(first)).toBeUndefined();
      const next = h.preparation.acceptedAttachmentSupport(second)!;
      expect(next).not.toBe(support);
      // Answered from commit on, before the preparation settles: the same support.
      expect(atCommit).toBe(next);
      const nextSites = siteRefs(nextOwner);
      await counted(counts, async () => next.anchor(nextSites.b));
      expect(counts.get(ANSWER)).toBe(2);
      expect(next.anchor(nextSites.b)).toMatchObject({ host: nextSites.app });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);

  test("computes nothing with attachment hooks off", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-t4-join-off-"));
    const counts = new Map<string, number>();
    try {
      const h = await harness(root, false);
      const { accepted } = await counted(counts, () => h.open());
      expect(h.preparation.acceptedAttachmentSupport(accepted)).toBeUndefined();
      expect(counts.get(ANSWER) ?? 0).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);
});
