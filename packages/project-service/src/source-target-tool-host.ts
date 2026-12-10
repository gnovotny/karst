/** Composition of standard target tools with durable source coordinators. */
import { sourceObservationSystemFaultV1 } from "@karst/authoring-surface/patch-source-observation";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  ownSourceTargetV1,
  unnamedCreateRootSlugV1,
  type SourceTargetRequestV1,
  type SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  MissingAttachmentKeyError,
  type ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  PROGRAM_METADATA_REFUSAL,
  type SourceTargetAdapterV1,
  type SourceTargetAuthoringCoordinatorV1,
} from "./source-target-authoring.js";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import { mintProgramId } from "./program-ids.js";
import { programWritablePathV1 } from "@karst/authoring-surface/source-write-paths";
import {
  applicationReadRequestShapeErrorV1,
  type ApplicationReadRequestV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { AttachmentAuthoringV1 } from "./attachment-authoring.js";
import { createApplicationProjectionReadV1 } from "./application-projection-read.js";
import type { ApplicationProjectionReaderV1 } from "./application-projection-inputs.js";

const UTF8 = new TextEncoder();
export interface SourceTargetOwnerV1 {
  readonly adapter: SourceTargetAdapterV1;
  readonly coordinator: SourceTargetAuthoringCoordinatorV1;
}
/** Mints (or, for a retried invocation, finds) an unnamed ephemeral create's program. */
export type SourceTargetEphemeralCreateV1 = (request: {
  readonly hint: string;
  readonly invocation: ToolInvocationIdV1;
  readonly name?: string;
  readonly ownerUserId?: string;
}) => Promise<
  | { readonly ok: true; readonly programId: ProgramId; readonly created: boolean }
  | { readonly ok: false; readonly diagnostic: ProgramDiagnosticV1 }
>;
type MutationInput = Parameters<SourceTargetToolHostV1["mutate"]>[1];

const PROGRAM_ROOT = "karst-programs/";
const refusal = (code: string, message: string, repair: string, params: Record<string, unknown>) =>
  Object.assign(new Error(message), {
    code,
    fault: "user" as const,
    repair: { id: repair, params },
  });

const coded = (diagnostic: { readonly message: string }) =>
  Object.assign(new Error(diagnostic.message), diagnostic);

/**
 * An unnamed ephemeral create: its source names its program root as
 * `karst-programs/<slug>/`, since the caller cannot know the ID the host mints. Checked before
 * minting, so a refused request mints nothing: every path the request authors lies under exactly
 * one such root whose slug is a valid Program ID (`unnamedCreateRootSlugV1`), and nothing in a
 * Patch or Source Edit request is refused before the gate. The slug is the mint hint; every path the
 * request names under that root, and nothing else, moves to `karst-programs/<programId>/`
 * through the grammar's own rebase. The
 * rebased request is a pure function of the request and the minted ID, so a retried invocation
 * (which the ID registry answers with the same ID, or KST_PROGRAM_ENDED once the program ended) carries the
 * same fingerprint and gets its retained result.
 */
async function unnamedEphemeralCreate(
  request: MutationInput,
  create: SourceTargetEphemeralCreateV1 | undefined,
  name: string | undefined,
  owner: string | null,
): Promise<{
  readonly target: Extract<SourceTargetV1, { kind: "program" }>;
  readonly created: boolean;
  readonly request: MutationInput;
  readonly from: string;
  readonly to: string;
}> {
  const adapter = request.adapter;
  if (create === undefined || adapter?.rebasePaths === undefined) {
    throw refusal(
      "KST_SOURCE_REQUEST_INVALID",
      create === undefined
        ? "Ephemeral program create is not available on this host"
        : "An unnamed ephemeral create is a source edit (apply_patch or source_edit) whose paths name its karst-programs/<slug>/ root",
      "fix-source-request",
      { component: "source-target", reason: "request-shape" },
    );
  }
  const owned = adapter.ownRequest(request.request);
  const parsed = adapter.parseRequest(owned);
  if (!parsed.ok) throw coded(parsed.failure.diagnostic);
  const slug = unnamedCreateRootSlugV1(parsed.paths);
  // The minted program's first mutation runs against empty source, so the coordinator refusals it
  // could give are checked here: revision metadata, a path the program cannot write, and an edit
  // that does not lower (an update of an absent file) or changes nothing.
  if (owned.metadata !== undefined)
    throw refusal("KST_SOURCE_REQUEST_INVALID", PROGRAM_METADATA_REFUSAL, "fix-source-request", {
      component: "source-target",
      reason: "request-shape",
    });
  const unwritable = parsed.paths.find((path) => !programWritablePathV1(slug as ProgramId, path));
  if (unwritable !== undefined)
    throw refusal(
      "KST_PROGRAM_SOURCE_INVALID",
      "The mutation names source outside its authorized target",
      "fix-program-paths",
      { reason: "outside-program", path: unwritable },
    );
  const lowered = await parsed.prepare([]);
  if (!lowered.ok) throw coded(lowered.failure.diagnostic);
  if (lowered.value.kind === "unchanged")
    throw refusal(
      "KST_SOURCE_REQUEST_INVALID",
      "An ephemeral create must author the program's source",
      "fix-source-request",
      { component: "source-target", reason: "request-shape" },
    );
  const from = `${PROGRAM_ROOT}${slug}/`;
  /**
   * The request moved from `from` to `to`, re-parsed. A moved request that exceeds a grammar limit
   * refuses with the grammar's coded diagnostic. The authored paths must move exactly: each to its
   * rebased path.
   */
  const moved = (to: string): MutationInput["request"] => {
    const rebase = (path: string) =>
      path.startsWith(from) ? `${to}${path.slice(from.length)}` : path;
    const rebased = adapter.rebasePaths!(owned, rebase);
    if (!rebased.ok) throw coded(rebased.failure.diagnostic);
    const after = adapter.parseRequest(rebased.request);
    if (!after.ok) throw coded(after.failure.diagnostic);
    const allowed = new Set(parsed.paths.flatMap((path) => [rebase(path), path]));
    const present = new Set(after.paths);
    if (
      after.paths.some((path) => !allowed.has(path)) ||
      parsed.paths.some((path) => !present.has(rebase(path)) && !present.has(path))
    ) {
      throw new Error("ephemeral create path rebase changed the request");
    }
    return rebased.request;
  };
  // Dry run before minting: a minted ID is the slug's mint prefix plus a fixed-length suffix, so
  // this placeholder moves every path by exactly as many bytes as the minted ID will.
  moved(`${PROGRAM_ROOT}${mintProgramId(slug, "0".repeat(16))}/`);
  const created = await create({
    hint: slug,
    invocation: request.context.invocationId,
    ...(name === undefined ? {} : { name }),
    ...(owner === null ? {} : { ownerUserId: owner }),
  });
  if (!created.ok) throw coded(created.diagnostic);
  const to = `${PROGRAM_ROOT}${created.programId}/`;
  return {
    target: Object.freeze({ kind: "program", programId: created.programId }),
    created: created.created,
    request: { ...request, request: moved(to) },
    from,
    to,
  };
}

export function createSourceTargetToolHostV1(input: {
  /**
   * The composition caches one owner per closed target with its backing: durable, or in memory
   * for a live ephemeral program.
   */
  readonly owner: (target: SourceTargetV1) => SourceTargetOwnerV1 | Promise<SourceTargetOwnerV1>;
  /** Absent: an unnamed ephemeral create refuses KST_SOURCE_REQUEST_INVALID. */
  readonly createEphemeral?: SourceTargetEphemeralCreateV1;
  /** The user a tool call's unnamed ephemeral create belongs to; absent or null: the project. */
  readonly ephemeralOwner?: (context: MutationInput["context"]) => string | null;
  /** Under the target turn, take the program's write lock and discard only an unsettled lifetime. */
  readonly discardEmptyEphemeral?: (programId: ProgramId) => Promise<boolean>;
  /** The attachment anchors of elements at the current accepted base (`application_read {node, attachments: true}`); absent: that read refuses as a system fault. */
  readonly attachmentAnchors?: AttachmentAuthoringV1["attachmentAnchors"];
}): SourceTargetToolHostV1 {
  // One projection cache for every conversation and peek of this host.
  const applications = createApplicationProjectionReadV1();
  /** A program has no application projection: refused before its owner is opened. */
  const projectOwner = async (target: SourceTargetV1) => {
    const owned = ownSourceTargetV1(target);
    if (owned.kind === "project")
      return { kind: "owner" as const, target: owned, owner: await input.owner(owned) };
    const { message, code, fault, repair } = applicationReadRequestShapeErrorV1(
      "application_read reads the project's application; a program has none",
      "target",
      "project",
    ) as Error & GateDiagnostic;
    return { kind: "refused" as const, diagnostics: [{ code, fault, message, repair }] };
  };
  /**
   * One application read. A coded refusal passes through; any other failure (a broken invariant
   * of the inputs, the derivation or this host) is a system fault, never the agent's request.
   */
  const readApplication = (
    target: SourceTargetV1,
    from: ApplicationProjectionReaderV1,
    request: ApplicationReadRequestV1,
  ) =>
    projectRead(target, async (project, coordinator) => {
      const read = await applications.read({
        target: project,
        coordinator,
        from,
        request,
        ...(input.attachmentAnchors === undefined
          ? {}
          : { attachmentAnchors: input.attachmentAnchors }),
      });
      if (read.kind === "read" && from !== "accepted" && read.draft === undefined)
        throw new Error("A conversation's application read returned no draft");
      return read;
    });
  const projectRead = async <T>(
    target: SourceTargetV1,
    read: (project: SourceTargetV1, coordinator: SourceTargetAuthoringCoordinatorV1) => Promise<T>,
  ) => {
    try {
      const project = await projectOwner(target);
      if (project.kind === "refused") return project;
      return await read(project.target, project.owner.coordinator);
    } catch (error) {
      const carrier = error as { code?: unknown; fault?: unknown } | null;
      if (
        typeof carrier?.code === "string" &&
        /^KST_[A-Z0-9_]+$/u.test(carrier.code) &&
        (carrier.fault === "user" || carrier.fault === "system")
      )
        throw error;
      throw Object.assign(
        new Error(
          `The application projection read failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          repair: { id: "report-system-fault", params: { reason: "application-projection" } },
        },
      );
    }
  };
  const host: SourceTargetToolHostV1 = {
    async observe(target, attachmentKey, view) {
      const owner = await input.owner(ownSourceTargetV1(target));
      const observed = await owner.coordinator.observe(attachmentKey, view);
      const semantic = targetSourceFactsV1(observed);
      return {
        target: observed.target,
        basis: observed.basis,
        draftBasis: observed.draftBasis,
        draft: observed.draft,
        files: observed.files,
        acceptedFiles: observed.acceptedFiles,
        allowsWrite: (path: string) => owner.adapter.allowsWrite(path),
        ...(observed.execution === undefined ? {} : { execution: observed.execution }),
        ...(semantic === undefined ? {} : { semantic }),
        ...(observed.semanticUnavailable === undefined
          ? {}
          : { semanticUnavailable: observed.semanticUnavailable }),
      };
    },
    async mutate(requested: SourceTargetRequestV1, given) {
      const key = given.context.attachment?.key;
      if (key === undefined)
        throw new MissingAttachmentKeyError(given.context.attachment?.client ?? "other");
      const unnamed =
        requested.kind === "program" && requested.programId === undefined
          ? await unnamedEphemeralCreate(
              given,
              input.createEphemeral,
              requested.name,
              input.ephemeralOwner?.(given.context) ?? null,
            )
          : undefined;
      const target = unnamed?.target ?? ownSourceTargetV1(requested);
      const request = unnamed?.request ?? given;
      const owner = await input.owner(target);
      const result = await owner.coordinator.mutate(
        {
          invocationId: request.context.invocationId,
          attachmentKey: key,
          ...(request.basis === undefined ? {} : { basis: request.basis }),
          ...(request.expectedDraft === undefined ? {} : { expectedDraft: request.expectedDraft }),
          ...(request.binding === undefined ? {} : { binding: request.binding }),
          ...(request.confirmation === undefined ? {} : { confirmation: request.confirmation }),
          ...(request.adapter === undefined
            ? {}
            : { adapter: request.adapter, request: request.request }),
          ...(request.operation === undefined ? {} : { operation: request.operation }),
          ...(request.programProfile === undefined
            ? {}
            : { programProfile: request.programProfile }),
          ...(request.programAttachment === undefined
            ? {}
            : { programAttachment: request.programAttachment }),
          ...(request.instanceId === undefined ? {} : { instanceId: request.instanceId }),
          ...(request.assemblyId === undefined ? {} : { assemblyId: request.assemblyId }),
          ...(request.assemblyPart === undefined ? {} : { assemblyPart: request.assemblyPart }),
          ...(request.collections === undefined ? {} : { collections: request.collections }),
          ...(request.catalogChanges === undefined
            ? {}
            : { catalogChanges: request.catalogChanges }),
          ...(request.templateFill === undefined ? {} : { templateFill: request.templateFill }),
          ...(request.templateFills === undefined ? {} : { templateFills: request.templateFills }),
          ...(request.nfEdit === undefined ? {} : { nfEdit: request.nfEdit }),
          ...(request.applicationWrite === undefined
            ? {}
            : { applicationWrite: request.applicationWrite }),
          ...(request.routable === true ? { routable: true as const } : {}),
          ...(request.rewrites === undefined ? {} : { rewrites: request.rewrites }),
          ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
          ...(request.renames === undefined ? {} : { renames: request.renames }),
          ...(request.renameAnswers === undefined ? {} : { renameAnswers: request.renameAnswers }),
          ...(request.draftOnly === true ? { draftOnly: true } : {}),
        },
        unnamed?.created === true && input.discardEmptyEphemeral !== undefined
          ? () => input.discardEmptyEphemeral!(ownProgramId(unnamed.target.programId))
          : undefined,
      );
      // The result names the minted target; `rebasedRoot` says where the request's root moved.
      if (unnamed !== undefined)
        return Object.freeze({ ...result, rebasedRoot: { from: unnamed.from, to: unnamed.to } });
      // A declaration's result names the contract the saved head records.
      if (
        request.operation !== "set-program-attachment" ||
        owner.adapter.attachmentContract === undefined ||
        (result.status !== "saved" && result.status !== "unchanged")
      )
        return result;
      const head = result.savedBasis ?? result.basis;
      if (head.kind !== "program" || head.intent !== "update") return result;
      return Object.freeze({
        ...result,
        attachment: await owner.adapter.attachmentContract(head.head),
      });
    },
    async dryRunApplicationWrite(target, request) {
      const { context, basis, applicationWrite, rewrites, draftOnly, metadata, confirmation } =
        request;
      const key = context.attachment?.key;
      if (key === undefined)
        throw new MissingAttachmentKeyError(context.attachment?.client ?? "other");
      const owner = await input.owner(ownSourceTargetV1(target));
      return owner.coordinator.dryRunApplicationWrite({
        invocationId: context.invocationId,
        attachmentKey: key,
        applicationWrite,
        ...(rewrites === undefined ? {} : { rewrites }),
        ...(basis === undefined ? {} : { basis }),
        ...(draftOnly === true ? { draftOnly } : {}),
        ...(metadata === undefined ? {} : { metadata }),
        ...(confirmation === undefined ? {} : { confirmation }),
      });
    },
    async templates(target, request) {
      const owner = await input.owner(ownSourceTargetV1(target));
      const { observation, result } = await owner.coordinator.templates(
        request.attachmentKey,
        request.query,
      );
      return {
        basis: observation.basis,
        draftBasis: observation.draftBasis,
        draft: observation.draft,
        result,
      };
    },
    async instances(target, request) {
      const owner = await input.owner(ownSourceTargetV1(target));
      const { observation, result } = await owner.coordinator.instances(
        request.attachmentKey,
        request.query,
      );
      return {
        basis: observation.basis,
        draftBasis: observation.draftBasis,
        draft: observation.draft,
        result,
      };
    },
    async assemblies(target, request) {
      const owner = await input.owner(ownSourceTargetV1(target));
      const { observation, result } = await owner.coordinator.instances(
        request.attachmentKey,
        request.query,
      );
      return {
        basis: observation.basis,
        draftBasis: observation.draftBasis,
        draft: observation.draft,
        result,
      };
    },
    async applicationProjection(target, request) {
      const read = await readApplication(
        target,
        { attachmentKey: request.attachmentKey },
        request.request,
      );
      if (read.kind === "refused") return read;
      // The projection reads only a clean draft, whose basis is the observed basis.
      return {
        kind: "read",
        basis: read.basis,
        draftBasis: read.basis,
        draft: read.draft!,
        result: read.result,
      };
    },
    async applicationGraph(target, request) {
      const read = await projectRead(target, (project, coordinator) =>
        applications.graph({
          target: project,
          coordinator,
          from: { attachmentKey: request.attachmentKey },
        }),
      );
      if (read.kind === "refused") return read;
      if (read.draft === undefined)
        throw new Error("A conversation's application graph read returned no draft");
      // The graph reads only a clean draft, whose basis is the observed basis.
      return {
        kind: "read",
        basis: read.basis,
        draftBasis: read.basis,
        draft: read.draft,
        graph: read.graph,
      };
    },
    async applicationGraphPeek(target) {
      const read = await projectRead(target, (project, coordinator) =>
        applications.graph({ target: project, coordinator, from: "accepted" }),
      );
      return read.kind === "refused"
        ? read
        : {
            kind: "read",
            basis: read.basis,
            graph: read.graph,
            areaDiagnostics: read.areaDiagnostics,
          };
    },
    async applicationProjectionPeek(target, request) {
      const read = await readApplication(target, "accepted", request.request);
      return read.kind === "refused"
        ? read
        : { kind: "read", basis: read.basis, result: read.result };
    },
    async recover(target, invocationId, binding) {
      return (await input.owner(ownSourceTargetV1(target))).coordinator.recover(
        invocationId,
        binding,
      );
    },
    async preview(requested, request) {
      const target = ownSourceTargetV1(requested);
      const owner = await input.owner(target);
      return owner.coordinator.withPreparedCandidate(request, async (prepared) => {
        if (prepared.kind === "result")
          return {
            revision: 1,
            target,
            basis: prepared.result.basis,
            draft: prepared.result.draft,
            outcome: prepared.result.status === "unchanged" ? "unchanged" : "refused",
            diagnostics: prepared.result.diagnostics,
          };
        const envelope = {
          revision: 1,
          target,
          basis: prepared.candidate.basis,
          draft: prepared.draft,
        };
        if (owner.adapter.describePrepared === undefined)
          throw Object.assign(
            new Error("This source owner cannot describe its qualified preparation"),
            {
              code: "KST_INTERNAL_FAULT",
              fault: "system",
              repair: {
                id: "report-system-fault",
                params: { reason: "source-preview-unavailable" },
              },
            },
          );
        const description = await owner.adapter.describePrepared(prepared.plan);
        if (!(await prepared.isCurrent()))
          return {
            ...envelope,
            outcome: "refused",
            diagnostics: [
              {
                code: "KST_SOURCE_TARGET_STALE",
                fault: "user",
                message:
                  "The source basis or working draft changed during preview; reread before assessing",
                repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
              },
            ],
          };
        const before = new Map(
          (await owner.adapter.snapshot(prepared.candidate.basis)).files.map((file) => [
            file.path,
            file.source,
          ]),
        );
        const after = new Map(description.files.map((file) => [file.path, file.source]));
        const paths = [...new Set([...before.keys(), ...after.keys()])]
          .filter((path) => before.get(path) !== after.get(path))
          .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
        const sourceState = (source: string | undefined) =>
          source === undefined
            ? { state: "absent" }
            : {
                state: "present",
                contentHash: sourceContentHashSync(UTF8.encode(source)),
              };
        return {
          ...envelope,
          outcome: "previewed",
          changed: {
            created: paths.filter((path) => !before.has(path)),
            updated: paths.filter((path) => before.has(path) && after.has(path)),
            deleted: paths.filter((path) => !after.has(path)),
          },
          sourceChanges: paths.map((path) => ({
            path,
            before: sourceState(before.get(path)),
            after: sourceState(after.get(path)),
          })),
          sourcePreview: {
            items: paths.map((path) => ({
              path,
              before: before.get(path) ?? null,
              after: after.get(path) ?? null,
            })),
            omittedPaths: [],
          },
          assessment: description.assessment,
          ...(description.impact === undefined ? {} : { impact: description.impact }),
          confirmation: description.confirmation,
          diagnostics: description.diagnostics,
        };
      });
    },
  };
  return Object.freeze(host);
}

/** Startup can advertise source tools before bootstrap has produced an accepted source owner. */
export function unavailableSourceTargetToolHostV1(): SourceTargetToolHostV1 {
  const unavailable = async (): Promise<never> => {
    const diagnostic = sourceObservationSystemFaultV1();
    throw Object.assign(new Error(diagnostic.message), diagnostic);
  };
  return Object.freeze({
    observe: unavailable,
    mutate: unavailable,
    dryRunApplicationWrite: unavailable,
    recover: unavailable,
    preview: unavailable,
    templates: unavailable,
    instances: unavailable,
    assemblies: unavailable,
    applicationProjection: unavailable,
    applicationProjectionPeek: unavailable,
    applicationGraph: unavailable,
    applicationGraphPeek: unavailable,
  });
}
