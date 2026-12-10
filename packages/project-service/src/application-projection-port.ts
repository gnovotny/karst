/**
 * The port behind Helm's projection routes (`application-projection-routes.ts`), over the
 * runtime's wrapped source target host. The element and catalog reads and the move check are
 * `application-projection-facts.ts`'s; the rebase also uses the accepted history
 * (`application-site-rebase.ts`).
 *
 * Reads and checks are peeks at the accepted head: no conversation's draft basis moves. The source
 * listing and read call the accepted observation tools (`source_list`, `source_read`) the runtime
 * builds over its protocol host, with no conversation, Pi or attachment. A check
 * saves nothing, so it takes no writer hold and does not wait for writes. A projection write is one
 * `application_write` batch of the allowlisted kinds; a stylesheet write replaces the text of the
 * one accepted stylesheet importing `karst/catalog/theme.css`, as a titled source edit. Both go
 * through the host's `mutate`, which the runtime's save guards wrap. Their identity:
 * - the attachment key {@link HELM_PROJECTION_ATTACHMENT_KEY}, whose draft only these writes use.
 *   A projection write never drafts; a stylesheet write the gate does not save discards its draft
 *   before it answers. The draft stays clean, so KST_WORKING_DRAFT_PENDING cannot fire;
 * - the invocation id, a hash of the browser's `requestId`, so a retry returns the stored result,
 *   and a binding, a hash of the owned body, so a retry with another body refuses.
 * Each write holds the application writer around its one mutation, as a chat turn does, so a hand
 * save in folder mode waits for it; writes run one at a time, so the holds of one key never overlap.
 * A `requestId` that has an outcome returns it first, whatever holds the writer or the save guards
 * refuse. While a service conversation's turn or run holds the writer, a new write refuses KST_HELM_EDIT_DURING_AGENT_TURN
 * and saves nothing, and a retry whose save is unsettled answers `uncertain` without saving.
 */
import type { ProjectAssetRefV1 } from "@karst/authoring";
import { hashCanonicalId } from "@karst/crypto";
import type {
  SourceTargetBasisV1,
  SourceTargetResultV1,
} from "@karst/authoring-surface/source-target-contract";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import type {
  ListSourceResultV1,
  ReadSourceResultV1,
} from "@karst/authoring-surface/agent-protocol-patch";
import type { PatchSourceObservationToolsV1 } from "@karst/authoring-surface/patch-source-observation";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import type {
  ApplicationProjectionRefusalV1,
  ApplicationProjectionWriteOutcomeV1,
} from "@karst/helm/projection-protocol";
import type { AppStylesheetWriteReplyV1 } from "@karst/helm/app-stylesheet-protocol";
import { appStylesheetsV1 } from "@karst/authoring-surface/app-stylesheet";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import {
  createApplicationProjectionFactsV1,
  type ApplicationServedUnitPortV1,
} from "./application-projection-facts.js";
import {
  rebaseApplicationSitesV1,
  type ApplicationSiteRebasePortsV1,
} from "./application-site-rebase.js";
import type { ConversationWriterHolds } from "./conversation-writer-holds.js";
import type { ProjectTemplateFillerV1 } from "./program-template-fill.js";
import type { ProjectActivityEmit } from "./activity.js";
import { canonicalJson } from "./atomic-store.js";
import { HELM_PROJECTION_ATTACHMENT_KEY } from "./source-target-authoring.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  type ApplicationProjectionPortReplyV1,
  type ApplicationProjectionPortV1,
  type ApplicationProjectionWriteV1,
  PROJECT,
  refusal,
  systemFault,
} from "./application-projection-routes.js";

/** The attachment key of every Helm projection write (`source-target-authoring.ts`). */
export { HELM_PROJECTION_ATTACHMENT_KEY };

const UTF8 = new TextEncoder();

/** The invocation id of a write: `ati1_b3:` and the domain-separated hash of its `requestId`. */
export function helmProjectionInvocationIdV1(
  requestId: string,
): ToolInvocationContextV1["invocationId"] {
  return hashCanonicalId("ati1_b3:", UTF8.encode(`helm-projection-write-v1\u0000${requestId}`));
}

/** The binding of a write: a hash of its owned body, which a retry under the same `requestId` must repeat. */
function helmProjectionBindingV1({
  basis,
  request,
  confirmation,
}: ApplicationProjectionWriteV1): string {
  return hashCanonicalId(
    "b3:",
    UTF8.encode(canonicalJson({ basis, request, confirmation: confirmation ?? null })),
  );
}

/** KST_HELM_EDIT_DURING_AGENT_TURN: a service conversation's turn or run holds the writer, so a new write saves nothing. */
const agentEditing = (): ApplicationProjectionRefusalV1 =>
  refusal([
    {
      code: "KST_HELM_EDIT_DURING_AGENT_TURN",
      fault: "user",
      message:
        "KST_HELM_EDIT_DURING_AGENT_TURN: An agent is editing the project; nothing was saved. Save again once its turn ends",
      repair: { id: "wait-for-agent-turn", params: {} },
    },
  ]);

/** KST_APP_STYLESHEET_NOT_UNIQUE: the project has no single app stylesheet, or a write named another path. */
const noAppStylesheet = (
  reason: "none" | "several" | "path",
  message: string,
): ApplicationProjectionRefusalV1 =>
  refusal([
    {
      code: "KST_APP_STYLESHEET_NOT_UNIQUE",
      fault: "user",
      message: `KST_APP_STYLESHEET_NOT_UNIQUE: ${message}; the app stylesheet is the one stylesheet importing karst/catalog/theme.css. Nothing was saved`,
      repair: { id: "keep-one-app-stylesheet", params: { reason } },
    },
  ]);

/** A source edit the gate did not save: its edit stays in the attachment's draft until discarded. */
const keptInDraft = (result: SourceTargetResultV1) =>
  result.status === "drafted" || result.status === "confirmation-required";

/**
 * An app stylesheet write's result. It saves, changes nothing or refuses. A gate refusal
 * (`drafted`) refuses with the gate's diagnostics; one that asks for a person's confirmation saved
 * nothing and refuses, since Settings does not ask. The port discarded either's draft.
 */
function stylesheetWriteReply(
  result: SourceTargetResultV1,
): ApplicationProjectionPortReplyV1<AppStylesheetWriteReplyV1> {
  const { status, diagnostics } = result;
  if (status === "refused" || status === "uncertain")
    return refusal(diagnostics, status, { basis: result.basis });
  if (status === "drafted") return refusal(diagnostics, "refused", { basis: result.basis });
  if (status === "saved" || status === "unchanged") {
    const basis = status === "saved" ? result.savedBasis : result.basis;
    if (basis === undefined)
      throw systemFault(`A ${status} app stylesheet write has no basis`, "helm-stylesheet-write");
    return Object.freeze({ revision: 1, outcome: status, basis, diagnostics });
  }
  if (status === "confirmation-required")
    return refusal(
      [
        ...diagnostics,
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          message:
            "KST_INTERNAL_FAULT: The app stylesheet write asks for a confirmation Settings does not give; nothing was saved",
          repair: { id: "report-system-fault", params: { reason: "helm-stylesheet-write" } },
        },
      ],
      "refused",
      { basis: result.basis },
    );
  throw systemFault(`An app stylesheet write returned ${status}`, "helm-stylesheet-write");
}

/**
 * A write's result as Helm reads it. `confirmation-required` carries the whole confirmation: a
 * reasons-only one is answered by sending the write again with `confirmation` and a fresh
 * `requestId`, misfits and rename questions through `confirm_operation` by its `operationId`.
 * A saved result rebuilt from history after a restart has no entries and answers with none.
 * Anything but these, a save, no change, a refusal or an unknown outcome is a fault here.
 */
function writeReply(
  result: SourceTargetResultV1,
): ApplicationProjectionPortReplyV1<ApplicationProjectionWriteOutcomeV1> {
  const { status, diagnostics, application } = result;
  if (status === "refused" || status === "uncertain") {
    return refusal(diagnostics, status, {
      basis: result.basis,
      ...(application === undefined ? {} : { application }),
    });
  }
  if (status === "saved" || status === "unchanged") {
    const basis = status === "saved" ? result.savedBasis : result.basis;
    const entries = application ?? (status === "saved" ? { entries: [] } : undefined);
    if (basis === undefined || entries === undefined)
      throw systemFault(
        `A ${status} Helm projection write has no basis or entries`,
        "helm-projection-write",
      );
    return Object.freeze({
      revision: 1,
      outcome: status,
      basis,
      application: entries,
      diagnostics,
    });
  }
  if (status === "confirmation-required") {
    if (result.confirmation === undefined)
      throw systemFault(
        "A Helm projection write asks for confirmation without one",
        "helm-projection-write",
      );
    return Object.freeze({
      revision: 1,
      outcome: status,
      basis: result.basis,
      confirmation: result.confirmation,
      diagnostics,
    });
  }
  // These writes never draft.
  throw systemFault(`A Helm projection write returned ${status}`, "helm-projection-write");
}

/** The accepted head's asset material the asset routes read: refs and bytes in the same order. */
export interface AcceptedAssetsV1 {
  readonly assetRefs: readonly ProjectAssetRefV1[];
  readonly assets: { readonly assets: readonly { readonly bytes: Uint8Array }[] };
}

export function createApplicationProjectionPortV1(input: {
  readonly host: SourceTargetToolHostV1;
  readonly writer: Pick<ConversationWriterHolds, "beginUnlessOthersHold" | "end">;
  /** Accepted history and the runtime's rebaser; without them a rebase is a system fault. */
  readonly sites?: ApplicationSiteRebasePortsV1;
  /** The project template catalog the element and catalog reads open; absent, they are system faults. */
  readonly templates?: () => Pick<ProjectTemplateFillerV1, "catalog"> | undefined;
  /** The served release's units, which element slots name; absent, no element has slots. */
  readonly servedUnit?: ApplicationServedUnitPortV1;
  /** The accepted observation tools the source routes call. */
  readonly source: Pick<PatchSourceObservationToolsV1, "source_list" | "source_read">;
  /**
   * The accepted head's assets, refs and bytes in the same order; null without an accepted head.
   * Absent, the asset routes are system faults.
   */
  readonly acceptedAssets?: () => Promise<AcceptedAssetsV1 | null>;
  readonly emit?: ProjectActivityEmit;
}): ApplicationProjectionPortV1 {
  const { host, writer } = input;
  const facts = createApplicationProjectionFactsV1({
    host,
    attachmentKey: HELM_PROJECTION_ATTACHMENT_KEY,
    templates: input.templates ?? (() => undefined),
    ...(input.servedUnit === undefined ? {} : { servedUnit: input.servedUnit }),
  });
  const acceptedAssets = async (): Promise<AcceptedAssetsV1> => {
    const found = await input.acceptedAssets?.();
    if (found === undefined || found === null)
      throw systemFault(
        found === undefined ? "Helm's asset routes have no accepted history" : "No accepted head",
        "helm-projection-assets",
      );
    return found;
  };
  let writes: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = writes.then(operation);
    writes = run.catch(() => undefined);
    return run;
  };
  const release = async () => {
    try {
      await writer.end(HELM_PROJECTION_ATTACHMENT_KEY);
    } catch (error) {
      // The write's result stands; a failed release is reported, as a chat turn's is.
      try {
        input.emit?.({
          kind: "note",
          component: "helm",
          level: "error",
          message: `could not release the Helm projection write's agent writer: ${errorDetail(error)}`,
        });
      } catch {
        /* Observation cannot change a settled write. */
      }
    }
  };
  /**
   * One write under `requestId`, in turn with every other: a known request returns its stored
   * outcome; a new one holds the writer around its one mutation, or refuses KST_HELM_EDIT_DURING_AGENT_TURN while another
   * holds it.
   */
  const held = <T>(
    requestId: string,
    binding: string,
    mutate: (
      context: ToolInvocationContextV1,
      binding: string,
    ) => Promise<SourceTargetResultV1 | ApplicationProjectionRefusalV1>,
    reply: (result: SourceTargetResultV1) => ApplicationProjectionPortReplyV1<T>,
  ): Promise<ApplicationProjectionPortReplyV1<T>> =>
    serial(async () => {
      const invocationId = helmProjectionInvocationIdV1(requestId);
      // Without the hold a known request returns its outcome; an unknown one saves nothing.
      const known = () => host.recover(PROJECT, invocationId, binding);
      let entered: boolean;
      try {
        entered = await writer.beginUnlessOthersHold(HELM_PROJECTION_ATTACHMENT_KEY);
      } catch (error) {
        const stored = await known();
        if (stored === null) throw error;
        return reply(stored);
      }
      if (!entered) {
        const stored = await known();
        return stored === null ? agentEditing() : reply(stored);
      }
      let result: SourceTargetResultV1 | ApplicationProjectionRefusalV1;
      try {
        // A known request returns its outcome before the runtime's save guards (historical mode) run,
        // which only a new request meets.
        result =
          (await known()) ??
          (await mutate(
            {
              revision: 1,
              transport: "program-direct",
              invocationId,
              attachment: { revision: 1, client: "other", key: HELM_PROJECTION_ATTACHMENT_KEY },
            },
            binding,
          ));
      } finally {
        await release();
      }
      return "outcome" in result ? result : reply(result);
    });
  /** The one accepted `.css` file importing the catalog theme, read at the accepted head. */
  const appStylesheet = async (): Promise<
    | { readonly basis: SourceTargetBasisV1; readonly path: string; readonly text: string }
    | ApplicationProjectionRefusalV1
  > => {
    const observed = await host.observe(PROJECT, HELM_PROJECTION_ATTACHMENT_KEY, "accepted");
    const found = appStylesheetsV1(observed.acceptedFiles);
    const [only] = found;
    if (only === undefined)
      return noAppStylesheet("none", "No accepted stylesheet imports karst/catalog/theme.css");
    if (found.length > 1)
      return noAppStylesheet(
        "several",
        `${found.map((file) => file.path).join(", ")} each import karst/catalog/theme.css`,
      );
    return { basis: observed.basis, path: only.path, text: only.source };
  };
  const port: ApplicationProjectionPortV1 = {
    element: (address) => facts.element(address),
    catalog: (query) => facts.catalog(query),
    check: (check) => facts.check(check),
    async read(request) {
      if (host.applicationProjectionPeek === undefined)
        throw systemFault("This host serves no application projection", "application-projection");
      const read = await host.applicationProjectionPeek(PROJECT, { request });
      return read.kind === "refused"
        ? refusal(read.diagnostics)
        : Object.freeze({ revision: 1, outcome: "read", basis: read.basis, result: read.result });
    },
    async graph() {
      if (host.applicationGraphPeek === undefined)
        throw systemFault("This host serves no application projection", "application-projection");
      const read = await host.applicationGraphPeek(PROJECT);
      return read.kind === "refused"
        ? refusal(read.diagnostics)
        : Object.freeze({
            revision: 1,
            outcome: "graph",
            basis: read.basis,
            graph: read.graph,
            areaDiagnostics: read.areaDiagnostics,
          });
    },
    write: (write) =>
      held(
        write.requestId,
        helmProjectionBindingV1(write),
        (context, binding) =>
          host.mutate(PROJECT, {
            context,
            operation: "application-write",
            applicationWrite: write.request,
            basis: write.basis,
            binding,
            ...(write.confirmation === undefined ? {} : { confirmation: write.confirmation }),
          }),
        writeReply,
      ),
    async source(tool, args) {
      const result = (await input.source[tool]({ ...args })).structuredContent as
        | ListSourceResultV1
        | ReadSourceResultV1;
      return result.outcome === "listed" || result.outcome === "read"
        ? result
        : refusal(result.diagnostics.items);
    },
    async assets() {
      const { assetRefs } = await acceptedAssets();
      const assets = assetRefs
        .map(({ path, byteLength, mimeType, contentId }) =>
          Object.freeze({ path, byteLength, mimeType, contentId }),
        )
        .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
      return Object.freeze({ revision: 1, outcome: "assets", assets: Object.freeze(assets) });
    },
    async asset(path) {
      const { assetRefs, assets } = await acceptedAssets();
      const at = assetRefs.findIndex((ref) => ref.path === path);
      if (at < 0)
        return refusal([
          {
            code: "KST_SOURCE_PATH_CONFLICT",
            fault: "user",
            message: `${path} is no asset at the accepted head`,
            repair: {
              id: "choose-supported-source-path",
              params: { path, reason: "missing-source" },
            },
          },
        ]);
      return Object.freeze({
        revision: 1,
        outcome: "asset",
        mimeType: assetRefs[at]!.mimeType,
        bytes: assets.assets[at]!.bytes,
      });
    },
    async stylesheet() {
      const found = await appStylesheet();
      return "outcome" in found
        ? found
        : Object.freeze({ revision: 1, outcome: "stylesheet", ...found });
    },
    writeStylesheet: (write) =>
      held(
        write.requestId,
        hashCanonicalId("b3:", UTF8.encode(canonicalJson(write))),
        async (context, binding) => {
          // A path that is no longer the app stylesheet saves nothing; a moved head refuses KST_SOURCE_TARGET_STALE.
          const found = await appStylesheet();
          if ("outcome" in found) return found;
          if (found.path !== write.path)
            return noAppStylesheet("path", `${write.path} is not the app stylesheet`);
          const result = await host.mutate(PROJECT, {
            context,
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [{ kind: "write", path: write.path, source: write.text }],
              metadata: { title: write.title },
            },
            basis: write.basis,
            binding,
          });
          // An edit the gate did not save stays in the draft; discarding it, under its own
          // invocation, keeps the key's draft clean for the next write.
          if (keptInDraft(result)) {
            const discarded = await host.mutate(PROJECT, {
              context: {
                ...context,
                invocationId: hashCanonicalId(
                  "ati1_b3:",
                  UTF8.encode(`helm-stylesheet-discard-v1\u0000${context.invocationId}`),
                ),
              },
              operation: "discard-draft",
            });
            if (discarded.status !== "discarded")
              throw systemFault(
                `Discarding a refused app stylesheet write returned ${discarded.status}`,
                "helm-stylesheet-write",
              );
          }
          return result;
        },
        stylesheetWriteReply,
      ),
    async rebase(request) {
      if (input.sites === undefined)
        throw systemFault("This host serves no selection rebase", "application-projection");
      const sites = await rebaseApplicationSitesV1(input.sites, request);
      return Object.freeze({ revision: 1, outcome: "rebased", basis: request.to, sites });
    },
  };
  return Object.freeze(port);
}
