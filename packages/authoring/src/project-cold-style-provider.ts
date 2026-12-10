/**
 * Service-private bridge from immutable cold facts to the style engine.
 * The preparer join composes this bridge with the canonical CSS/dependency provider and adds
 * the resulting binding to PreparedRevisionV3.
 */
import {
  isAuthenticColdStylePreparationV1,
  isAuthenticColdStyleProviderV1,
  isAuthenticColdStyleStagedRecoveryAttemptV1,
  isAuthenticColdStyleStagedRecoveryV1,
  type AcceptedColdStyleMaterialV1,
  type ColdStyleCorpusV1,
  type ColdStyleDiagnostic,
  type ColdStylePreparationAttempt,
  type ColdStylePreparationKind,
  type ColdStyleProvider,
  type IncrementalStyleProvider,
  type ColdStyleRecoveryAttempt,
  type ColdStyleStagedRecoveryAttempt,
  type ColdStyleRecoverySettlementAttempt,
  type ColdStyleRecoveryRequest,
  type ColdStyleWork,
  type PreparedColdStyleV1,
  type BoundColdStyleSettlementV2,
  type StyleChainBasisV1,
  type ColdStyleSettlementAttempt,
  type ColdStyleSettlementBindingAttempt,
  type ColdStyleSettlementDiscardAttempt,
  type ColdStyleSettlementResult,
  type ProspectiveColdStyleSettlementV1,
  type StagedColdStyleRecoveryV2,
  type WarmStyleLifecycleWork,
  type WarmStylePreparationAttempt,
  type WarmStyleWork,
  RETAINED_ACCEPTED_EVIDENCE,
} from "@karst/style-engine/cold-style-provider";
import { isCanonicalId } from "@karst/crypto";

import {
  isAuthenticSemanticProjectUnitFactsV1,
  type ColdFactDiagnostic,
  type ColdFactSnapshot,
} from "./project-revision-preparer.js";
import { findSortedPath } from "./project-sorted-path-internal.js";
import { decodePreparedRevisionV3, encodePreparedRevisionV3 } from "./project-revision-codecs.js";
import type { PreparedRevisionV3 } from "./project-revision-values.js";

export type ProjectColdStyleCorpusAttempt =
  | { readonly kind: "selected"; readonly corpus: ColdStyleCorpusV1 }
  | { readonly kind: "unselected" }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    }
  | { readonly kind: "cancelled" };

export interface ProjectColdStyleCorpusProvider {
  /** Selects CSS/dependencies/assets only from this complete immutable fact snapshot. */
  select(facts: ColdFactSnapshot, signal: AbortSignal): Promise<ProjectColdStyleCorpusAttempt>;
  /** Retained-corpus projection. Absence requires a named cold recovery. */
  warmSelect?(
    input: Readonly<{
      before: ColdFactSnapshot;
      prospective: ColdFactSnapshot;
      acceptedCorpus: ColdStyleCorpusV1;
      changedSourcePaths: readonly string[];
      changedAssetPaths: readonly string[];
    }>,
    signal: AbortSignal,
  ): Promise<ProjectColdStyleCorpusAttempt>;
}

interface ProjectColdStylePrepareRequest {
  readonly kind: ColdStylePreparationKind;
  readonly facts: ColdFactSnapshot;
  readonly accepted?: AcceptedColdStyleMaterialV1;
  /** A recovery's staged token, whose corpus serves a request naming its exact facts object. */
  readonly stagedRecovery?: StagedColdStyleRecoveryV2;
}

type ProjectColdStylePrepareAttempt =
  | {
      readonly kind: "prepared";
      readonly style: PreparedColdStyleV1;
      readonly work: ColdStyleWork;
    }
  | {
      readonly kind: "unselected" | "cancelled";
      readonly work: ColdStyleWork;
    }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];
      readonly work: ColdStyleWork;
    };

export type ProjectColdStyleWork = ColdStyleWork;

interface ProjectWarmStylePrepareRequest {
  readonly before: ColdFactSnapshot;
  readonly prospective: ColdFactSnapshot;
  readonly accepted: AcceptedColdStyleMaterialV1;
  readonly chain?: ProjectWarmStyleChainV1;
}

/**
 * A chained preparation's tip: its bound style, its facts, and the paths whose bytes changed
 * since them. A step that resets the accumulator continues the tip's style when the tip's
 * derivation context is the step's.
 */
export interface ProjectWarmStyleChainV1 {
  readonly basis: BoundColdStyleSettlementV2;
  readonly before: ColdFactSnapshot;
  readonly changedPaths: readonly string[];
}

export type ProjectWarmStylePrepareAttempt =
  | { readonly kind: "prepared"; readonly style: PreparedColdStyleV1; readonly work: WarmStyleWork }
  | Exclude<WarmStylePreparationAttempt, { readonly kind: "prepared" }>;

export interface ProjectColdStyleProvider {
  prepare(
    request: ProjectColdStylePrepareRequest,
    signal: AbortSignal,
  ): Promise<ProjectColdStylePrepareAttempt>;
  recover(
    request: ColdStyleRecoveryRequest,
    signal: AbortSignal,
  ): Promise<ColdStyleRecoveryAttempt>;
  /** Recover an accepted occurrence from the exact cold-fact-snapshot-selected corpus. */
  recoverFacts(
    request: {
      readonly facts: ColdFactSnapshot;
      readonly occurrence: ColdStyleRecoveryRequest["occurrence"];
    },
    signal: AbortSignal,
  ): Promise<ColdStyleStagedRecoveryAttempt>;
  settleRecovery(
    staged: readonly StagedColdStyleRecoveryV2[],
    result: "retain" | "discard",
  ): Promise<ColdStyleRecoverySettlementAttempt>;
  bindSettlement(
    settlement: ProspectiveColdStyleSettlementV1,
    prepared: PreparedRevisionV3,
  ): ColdStyleSettlementBindingAttempt | Promise<ColdStyleSettlementBindingAttempt>;
  discardSettlement(
    settlement: ProspectiveColdStyleSettlementV1,
  ): Promise<ColdStyleSettlementDiscardAttempt>;
  settle(
    settlement: BoundColdStyleSettlementV2,
    result: ColdStyleSettlementResult,
  ): Promise<ColdStyleSettlementAttempt>;
  prepareWarm?(
    request: ProjectWarmStylePrepareRequest,
    signal: AbortSignal,
  ): Promise<ProjectWarmStylePrepareAttempt>;
  lifecycleWork?(
    settlement: ProspectiveColdStyleSettlementV1 | BoundColdStyleSettlementV2,
  ): WarmStyleLifecycleWork | undefined;
}

const PROJECT_COLD_STYLE_PREPARED_ORIGINS = new WeakMap<
  ProjectColdStyleProvider,
  WeakMap<object, ColdFactSnapshot>
>();
const PROJECT_COLD_STYLE_PREPARED_CORPORA = new WeakMap<object, ColdStyleCorpusV1>();
const PROJECT_COLD_STYLE_PROVIDERS = new WeakSet<object>();
const PROJECT_COLD_STYLE_RECOVERY_ATTEMPT_OWNERS = new WeakMap<object, ProjectColdStyleProvider>();
const PROJECT_COLD_STYLE_RECOVERY_TOKEN_OWNERS = new WeakMap<
  object,
  { readonly provider: ProjectColdStyleProvider; readonly facts: ColdFactSnapshot }
>();

function ownProjectColdStyleRecoveryAttemptV1<T extends ColdStyleStagedRecoveryAttempt>(
  provider: ProjectColdStyleProvider,
  attempt: T,
): T {
  PROJECT_COLD_STYLE_RECOVERY_ATTEMPT_OWNERS.set(attempt, provider);
  return attempt;
}

export function isAuthenticProjectColdStyleProviderV1(provider: ProjectColdStyleProvider): boolean {
  return PROJECT_COLD_STYLE_PROVIDERS.has(provider);
}

export function isAuthenticProjectColdStyleRecoveryAttemptV1(
  provider: ProjectColdStyleProvider,
  attempt: ColdStyleStagedRecoveryAttempt,
): boolean {
  return PROJECT_COLD_STYLE_RECOVERY_ATTEMPT_OWNERS.get(attempt) === provider;
}

export function isAuthenticProjectColdStyleRecoveryV1(
  provider: ProjectColdStyleProvider,
  staged: StagedColdStyleRecoveryV2,
  facts: ColdFactSnapshot,
): boolean {
  const owner = PROJECT_COLD_STYLE_RECOVERY_TOKEN_OWNERS.get(staged);
  return owner?.provider === provider && owner.facts === facts;
}

/** Current selected corpus retained with an authenticated prepared style output. */
export function projectColdStylePreparedCorpusV1(
  provider: ProjectColdStyleProvider,
  style: PreparedColdStyleV1,
  facts?: ColdFactSnapshot,
): ColdStyleCorpusV1 | undefined {
  const origin = PROJECT_COLD_STYLE_PREPARED_ORIGINS.get(provider)?.get(style);
  return origin !== undefined && (facts === undefined || origin === facts)
    ? PROJECT_COLD_STYLE_PREPARED_CORPORA.get(style)
    : undefined;
}

const EMPTY_STYLE_WORK = Object.freeze({
  candidateSourceUnitsScanned: 0,
  candidateAdditions: 0,
  styleAccumulatorReset: false,
  tailwindBuilds: 0,
  tailwindCandidatesSubmitted: 0,
  tailwindCompilerRebuilds: 0,
  lightningPasses: 0,
  assetRewritePasses: 0,
  finalStyleInspections: 0,
  styleEvidenceUnitsRecomputed: 0,
});

const EMPTY_WARM_STYLE_WORK: WarmStyleWork = Object.freeze({
  ...EMPTY_STYLE_WORK,
  changedSelectedSourceUnits: 0,
  retainedEvidenceUnitsReused: 0,
  compilerMutationLocks: 0,
  acceptedFrontierReconstructions: 0,
  prospectiveFrontiersCreated: 0,
});

function diagnosticFromStyle(
  diagnostic: Extract<
    ColdStylePreparationAttempt,
    { readonly kind: "refused" | "held" }
  >["diagnostics"][number],
): ColdStyleDiagnostic {
  return Object.freeze({
    code: diagnostic.code,
    fault: diagnostic.fault,
    message: diagnostic.message,
    repair: Object.freeze({
      id: diagnostic.repair.id,
      params: Object.freeze({ ...diagnostic.repair.params }),
    }),
  });
}

function normalizedId(facts: ColdFactSnapshot): `npr2_b3:${string}` {
  const id = facts.normalized.revision.normalizedProjectRevisionId;
  if (!isCanonicalId("npr2_b3:", id)) {
    throw new TypeError("T3F facts carry a non-final normalized project identity");
  }
  return id;
}

/** Accepted revisions whose corpus a warm preparation may start from: those with style evidence. */
const RETAINED_ACCEPTED_CORPORA = RETAINED_ACCEPTED_EVIDENCE;

/** Compose only the cold style slice; this function does not publish facts or settle a frontier. */
export function createProjectColdStyleProvider(input: {
  readonly corpus: ProjectColdStyleCorpusProvider;
  readonly style: ColdStyleProvider | IncrementalStyleProvider;
}): ProjectColdStyleProvider {
  const preparedOrigins = new WeakMap<object, ColdFactSnapshot>();
  const prospectiveCorpora = new WeakMap<ProspectiveColdStyleSettlementV1, ColdStyleCorpusV1>();
  const boundCorpora = new WeakMap<BoundColdStyleSettlementV2, ColdStyleCorpusV1>();
  const recoveryCorpora = new WeakMap<StagedColdStyleRecoveryV2, ColdStyleCorpusV1>();
  // By accepted revision, oldest first, for the newest `RETAINED_ACCEPTED_CORPORA` revisions. A
  // warm request against an older revision answers `cold-required`.
  const acceptedCorpora = new Map<
    string,
    Readonly<{
      acceptedStyleStateId: string;
      corpus: ColdStyleCorpusV1;
    }>
  >();
  const retainAcceptedCorpus = (
    acceptedRevisionId: string,
    acceptedStyleStateId: string,
    corpus: ColdStyleCorpusV1,
  ): void => {
    acceptedCorpora.delete(acceptedRevisionId);
    acceptedCorpora.set(acceptedRevisionId, Object.freeze({ acceptedStyleStateId, corpus }));
    for (const oldest of acceptedCorpora.keys()) {
      if (acceptedCorpora.size <= RETAINED_ACCEPTED_CORPORA) break;
      acceptedCorpora.delete(oldest);
    }
  };
  const stagedCorpusOf = (
    request: ProjectColdStylePrepareRequest,
  ): ColdStyleCorpusV1 | undefined => {
    if (request.stagedRecovery === undefined) return undefined;
    const owner = PROJECT_COLD_STYLE_RECOVERY_TOKEN_OWNERS.get(request.stagedRecovery);
    return owner?.provider === provider && owner.facts === request.facts
      ? recoveryCorpora.get(request.stagedRecovery)
      : undefined;
  };
  const provider: ProjectColdStyleProvider = {
    async prepare(request, signal) {
      if (signal.aborted) return { kind: "cancelled", work: EMPTY_STYLE_WORK };
      const stagedCorpus = stagedCorpusOf(request);
      let selected: ProjectColdStyleCorpusAttempt;
      try {
        selected =
          stagedCorpus === undefined
            ? await input.corpus.select(request.facts, signal)
            : { kind: "selected", corpus: stagedCorpus };
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            Object.freeze({
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: error instanceof Error ? error.message : "style corpus selection failed",
              repair: Object.freeze({
                id: "report-system-fault",
                params: Object.freeze({ component: "project-cold-style-provider" }),
              }),
            }),
          ],
          work: EMPTY_STYLE_WORK,
        };
      }
      if (signal.aborted || selected.kind === "cancelled") {
        return { kind: "cancelled", work: EMPTY_STYLE_WORK };
      }
      if (selected.kind === "refused" || selected.kind === "held") {
        return { kind: selected.kind, diagnostics: selected.diagnostics, work: EMPTY_STYLE_WORK };
      }
      let result: ColdStylePreparationAttempt;
      try {
        result = await input.style.prepare(
          {
            kind: request.kind,
            normalizedProjectRevisionId: normalizedId(request.facts),
            corpus: selected.kind === "selected" ? selected.corpus : null,
            ...(request.accepted === undefined ? {} : { accepted: request.accepted }),
            ...(request.stagedRecovery === undefined
              ? {}
              : { stagedRecovery: request.stagedRecovery }),
          },
          signal,
        );
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: error instanceof Error ? error.message : "cold style preparation failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider" },
              },
            },
          ],
          work: EMPTY_STYLE_WORK,
        };
      }
      if (result.kind === "prepared") {
        if (isAuthenticColdStylePreparationV1(input.style, result.value)) {
          preparedOrigins.set(result.value, request.facts);
          if (selected.kind === "selected") {
            prospectiveCorpora.set(result.value.settlement, selected.corpus);
            PROJECT_COLD_STYLE_PREPARED_CORPORA.set(result.value, selected.corpus);
          }
        }
        return { kind: "prepared", style: result.value, work: result.work };
      }
      if (result.kind === "refused" || result.kind === "held") {
        return {
          kind: result.kind,
          diagnostics: result.diagnostics.map(diagnosticFromStyle) as [
            ColdFactDiagnostic,
            ...ColdFactDiagnostic[],
          ],
          work: result.work,
        };
      }
      return { kind: result.kind, work: result.work };
    },

    async recover(request, signal) {
      try {
        const recovered = await input.style.recover(request, signal);
        if (recovered.kind === "recovered") {
          retainAcceptedCorpus(
            recovered.acceptedRevisionId,
            recovered.acceptedStyleStateId,
            request.corpus,
          );
        }
        return recovered;
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: error instanceof Error ? error.message : "cold style recovery failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider" },
              },
            },
          ],
          work: EMPTY_STYLE_WORK,
        };
      }
    },

    async recoverFacts(request, signal) {
      if (signal.aborted)
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "cancelled",
          work: EMPTY_STYLE_WORK,
        });
      if (!isAuthenticColdStyleProviderV1(input.style)) {
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: "style recovery requires the canonical T3S provider",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "recovery-provenance" },
              },
            },
          ],
          work: EMPTY_STYLE_WORK,
        });
      }
      let selected: ProjectColdStyleCorpusAttempt;
      try {
        selected = await input.corpus.select(request.facts, signal);
      } catch (error) {
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message:
                error instanceof Error ? error.message : "style recovery corpus selection failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "recovery-corpus" },
              },
            },
          ],
          work: EMPTY_STYLE_WORK,
        });
      }
      if (signal.aborted || selected.kind === "cancelled") {
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "cancelled",
          work: EMPTY_STYLE_WORK,
        });
      }
      if (selected.kind === "refused" || selected.kind === "held") {
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "held",
          diagnostics: selected.diagnostics,
          work: EMPTY_STYLE_WORK,
        });
      }
      if (selected.kind !== "selected") {
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: "accepted style occurrence has no selected cold corpus",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "recovery-corpus" },
              },
            },
          ],
          work: EMPTY_STYLE_WORK,
        });
      }
      try {
        const attempt = await input.style.stageRecovery(
          {
            occurrence: request.occurrence,
            corpus: selected.corpus,
          },
          signal,
        );
        if (
          !isAuthenticColdStyleStagedRecoveryAttemptV1(input.style, attempt) ||
          (attempt.kind === "recovered" &&
            !isAuthenticColdStyleStagedRecoveryV1(input.style, attempt.staged))
        ) {
          if (
            attempt.kind === "recovered" &&
            isAuthenticColdStyleStagedRecoveryV1(input.style, attempt.staged)
          ) {
            await input.style.settleRecovery([attempt.staged], "discard");
          }
          return ownProjectColdStyleRecoveryAttemptV1(provider, {
            kind: "held",
            diagnostics: [
              {
                code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                fault: "system",
                message: "style recovery returned noncanonical T3S provenance",
                repair: {
                  id: "report-system-fault",
                  params: {
                    component: "project-cold-style-provider",
                    phase: "recovery-provenance",
                  },
                },
              },
            ],
            work: attempt.work,
          });
        }
        if (attempt.kind === "recovered") {
          PROJECT_COLD_STYLE_RECOVERY_TOKEN_OWNERS.set(attempt.staged, {
            provider,
            facts: request.facts,
          });
          recoveryCorpora.set(attempt.staged, selected.corpus);
        }
        return ownProjectColdStyleRecoveryAttemptV1(provider, attempt);
      } catch (error) {
        return ownProjectColdStyleRecoveryAttemptV1(provider, {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message:
                error instanceof Error ? error.message : "cold style recovery staging failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "recovery-stage" },
              },
            },
          ],
          work: EMPTY_STYLE_WORK,
        });
      }
    },

    async settleRecovery(staged, result) {
      if (
        staged.some(
          (value) => PROJECT_COLD_STYLE_RECOVERY_TOKEN_OWNERS.get(value)?.provider !== provider,
        )
      ) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: "style recovery settlement requires exact staged-token provenance",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "recovery-settlement" },
              },
            },
          ],
        };
      }
      try {
        const settled = await input.style.settleRecovery(staged, result);
        if (settled.kind === "settled" && result === "retain") {
          for (const token of staged) {
            const corpus = recoveryCorpora.get(token);
            if (corpus !== undefined) {
              retainAcceptedCorpus(token.acceptedRevisionId, token.acceptedStyleStateId, corpus);
            }
          }
        }
        return settled;
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message:
                error instanceof Error ? error.message : "cold style recovery settlement failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "recovery-settlement" },
              },
            },
          ],
        };
      }
    },

    bindSettlement(settlement, prepared) {
      const cleanup = async (error: unknown): Promise<ColdStyleSettlementBindingAttempt> => {
        const discarded = await input.style.discardSettlement(settlement);
        if (discarded.kind === "held") return discarded;
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message:
                error instanceof Error ? error.message : "cold style settlement binding failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "settlement-binding" },
              },
            },
          ],
        };
      };
      try {
        const exact = decodePreparedRevisionV3(encodePreparedRevisionV3(prepared));
        if (exact.style === undefined)
          throw new TypeError("Prepared Revision has no style binding");
        if (
          exact.style.acceptedStyleStateId !== settlement.acceptedStyleStateId ||
          exact.style.prospectiveAccumulatorId !== settlement.accumulatorId ||
          exact.style.compileInputId !== settlement.compileInputId ||
          exact.style.artifactId !== settlement.artifactId
        )
          throw new TypeError("Prepared Revision style binding does not match private settlement");
        const finish = (
          bound: ColdStyleSettlementBindingAttempt,
        ): ColdStyleSettlementBindingAttempt => {
          if (bound.kind === "bound") {
            const corpus = prospectiveCorpora.get(settlement);
            if (corpus !== undefined) boundCorpora.set(bound.value, corpus);
          }
          return bound;
        };
        const pending = input.style.bindSettlement(settlement, exact.preparedId);
        return pending instanceof Promise ? pending.then(finish, cleanup) : finish(pending);
      } catch (error) {
        return cleanup(error);
      }
    },

    async discardSettlement(settlement) {
      try {
        return await input.style.discardSettlement(settlement);
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message:
                error instanceof Error ? error.message : "cold style settlement discard failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider", phase: "settlement-discard" },
              },
            },
          ],
        };
      }
    },

    async settle(settlement, result) {
      const settled = await input.style.settle(settlement, result);
      if (settled.kind === "settled" && result.kind === "committed") {
        const corpus = boundCorpora.get(settlement);
        if (corpus !== undefined) {
          retainAcceptedCorpus(result.acceptedRevisionId, settlement.acceptedStyleStateId, corpus);
        }
      }
      return settled;
    },

    async prepareWarm(request, signal) {
      if (signal.aborted) return { kind: "cancelled", work: EMPTY_WARM_STYLE_WORK };
      try {
        if (
          request.before.derivationContextId !== request.prospective.derivationContextId ||
          normalizedId(request.before) !==
            request.accepted.acceptedStyleState.normalizedProjectRevisionId
        ) {
          throw new TypeError("warm style predecessor does not match its accepted facts");
        }
        const changedSourcePaths: string[] = [];
        const changedAssetPaths: string[] = [];
        const unitKinds = (before: ColdFactSnapshot, path: string) => {
          const from = findSortedPath(before.semanticUnits, path);
          const to = findSortedPath(request.prospective.semanticUnits, path);
          if (
            (from !== undefined && !isAuthenticSemanticProjectUnitFactsV1(from)) ||
            (to !== undefined && !isAuthenticSemanticProjectUnitFactsV1(to))
          )
            throw new TypeError(`warm style unit facts are not authentic at ${path}`);
          return new Set([from?.unitKind, to?.unitKind]);
        };
        for (const path of request.prospective.impact.changedPaths) {
          const kinds = unitKinds(request.before, path);
          if (kinds.has("module") || kinds.has("stylesheet")) changedSourcePaths.push(path);
          if (kinds.has("asset")) changedAssetPaths.push(path);
        }
        const chain = request.chain;
        let styleChain: StyleChainBasisV1 | undefined;
        if (
          chain !== undefined &&
          chain.before.derivationContextId === request.prospective.derivationContextId
        ) {
          styleChain = Object.freeze({
            basis: chain.basis,
            basisNormalizedProjectRevisionId: normalizedId(chain.before),
            changedSourcePaths: Object.freeze(
              chain.changedPaths.filter((path) => {
                const kinds = unitKinds(chain.before, path);
                return kinds.has("module") || kinds.has("stylesheet");
              }),
            ),
          });
        }
        const retained = acceptedCorpora.get(request.accepted.acceptedRevisionId);
        if (
          retained === undefined ||
          retained.acceptedStyleStateId !==
            request.accepted.acceptedStyleState.acceptedStyleStateId ||
          input.corpus.warmSelect === undefined ||
          !("prepareWarm" in input.style)
        ) {
          return {
            kind: "cold-required",
            reason: "accepted-style-evidence-missing",
            work: EMPTY_WARM_STYLE_WORK,
          };
        }
        const selected = await input.corpus.warmSelect(
          {
            before: request.before,
            prospective: request.prospective,
            acceptedCorpus: retained.corpus,
            changedSourcePaths: Object.freeze(changedSourcePaths),
            changedAssetPaths: Object.freeze(changedAssetPaths),
          },
          signal,
        );
        if (signal.aborted || selected.kind === "cancelled") {
          return { kind: "cancelled", work: EMPTY_WARM_STYLE_WORK };
        }
        if (selected.kind === "refused" || selected.kind === "held") {
          return {
            kind: selected.kind,
            diagnostics: selected.diagnostics,
            work: EMPTY_WARM_STYLE_WORK,
          };
        }
        const result = await input.style.prepareWarm(
          {
            normalizedProjectRevisionId: normalizedId(request.prospective),
            corpus: selected.kind === "selected" ? selected.corpus : null,
            accepted: request.accepted,
            changedSourcePaths: Object.freeze(changedSourcePaths),
            changedAssetPaths: Object.freeze(changedAssetPaths),
            ...(styleChain === undefined ? {} : { chain: styleChain }),
          },
          signal,
        );
        if (result.kind === "prepared") {
          if (!isAuthenticColdStylePreparationV1(input.style, result.value)) {
            return {
              kind: "held",
              diagnostics: [
                {
                  code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                  fault: "system",
                  message: "warm style preparation returned noncanonical provenance",
                  repair: {
                    id: "report-system-fault",
                    params: { component: "project-cold-style-provider" },
                  },
                },
              ],
              work: result.work,
            };
          }
          preparedOrigins.set(result.value, request.prospective);
          if (selected.kind === "selected") {
            prospectiveCorpora.set(result.value.settlement, selected.corpus);
            PROJECT_COLD_STYLE_PREPARED_CORPORA.set(result.value, selected.corpus);
          }
          return { kind: "prepared", style: result.value, work: result.work };
        }
        if (result.kind === "refused" || result.kind === "held") {
          return {
            kind: result.kind,
            diagnostics: result.diagnostics.map(diagnosticFromStyle) as [
              ColdStyleDiagnostic,
              ...ColdStyleDiagnostic[],
            ],
            work: result.work,
          };
        }
        return result;
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: error instanceof Error ? error.message : "warm style preparation failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-provider" },
              },
            },
          ],
          work: EMPTY_WARM_STYLE_WORK,
        };
      }
    },

    lifecycleWork(settlement) {
      return "lifecycleWork" in input.style ? input.style.lifecycleWork(settlement) : undefined;
    },
  };
  PROJECT_COLD_STYLE_PREPARED_ORIGINS.set(provider, preparedOrigins);
  PROJECT_COLD_STYLE_PROVIDERS.add(provider);
  return Object.freeze(provider);
}
