/** Standard source tools over an explicitly selected or host-bound source owner. */
import { toolDescription, fieldText } from "./prompt-fragment.js";
import { nfPatchLinesV1 } from "@karst/nf-transform/source-lines";
import type {
  AdmissionConfigurationV1,
  InstanceRecordV1,
  InterpreterProfile,
  SharedModuleProfile,
} from "@karst/nf-core";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { AppLowContrastV1 } from "./app-theme-contrast.js";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import { hashCanonicalId } from "@karst/crypto";
import type { AuthoredSiteAddress } from "@karst/atlas";
import {
  PATCH_TOOL_SPEC_V1,
  PATCH_LIMITS_V1,
  matchingSourceFilesV1,
} from "./agent-protocol-patch.js";
import { parsePatchEnvelopeV1 } from "./patch-envelope-v1.js";
import { replacementSkipNoticesV1 } from "./source-edit-v1.js";
import {
  sourceControlCharacterMessageV1,
  sourceControlCharacterV1,
} from "./source-control-characters.js";
import { sourceSearchPreviewV1 } from "./patch-source-observation.js";
import { SOURCE_EDIT_TOOL_SPECS_V1 } from "./agent-protocol-source-edit.js";
import { BASH_LIMITS_V1, BASH_TOOL_NAME_V1, BASH_TOOL_SPEC_V1 } from "./agent-protocol-bash.js";
import {
  AgentBashUnavailableError,
  runAgentBashV1,
  type AgentBashAttachmentsV1,
  type AgentBashGraphProviderV1,
  type AgentBashGuidanceV1,
  type AgentBashNetworkV1,
} from "./agent-bash-runner.js";
import type { SecureFetch } from "just-bash";
import type { SourceComponentRefV1, SourceFactsV1 } from "./source-facts.js";
import { servedAddressesV1 } from "./served-addresses.js";
import { SOURCE_OBSERVATION_TOOL_SPECS_V3 } from "./source-observation-tools-v3.js";
import {
  ownAuthoringConfirmationV3,
  type AuthoringConfirmationV3,
} from "./authoring-results-v3.js";
import { shapeRenameRefusal, type ShapeRename } from "@karst/db/shape/renames";
import {
  HISTORY_SHAPE_RENAME_QUESTIONS_MAX,
  parseHistoryShapeRenameAnswersV1,
  type HistoryShapeRenameAnswerV1,
} from "./project-history-contract.js";
import {
  parseRevisionMetadataInputV1,
  type RevisionMetadataInputV1,
} from "@karst/authoring/project-history-metadata";
import { REVISION_METADATA_INPUT_SCHEMA_V1 } from "./revision-metadata-input-schema.js";
import {
  ownListSourceRequestV3,
  ownReadSourceRequestV3,
  ownSearchSourceRequestV3,
} from "./source-authoring-requests-v3.js";
import { PATCH_SOURCE_ADAPTER_V3, SOURCE_EDIT_ADAPTER_V2 } from "./source-format-adapters.js";
import type { SourceMutationAdapterV1 } from "./source-authoring-contract.js";
import {
  ownWorkingDraftInvocationContextV1,
  MissingAttachmentKeyError,
  type ToolInvocationContextV1,
} from "./tool-invocation-context-v1.js";
import {
  createProtocolToolSurfaceV1,
  codedDiagnosticFrom,
  namedShapesV1,
  serveRegisteredDiagnosticV1,
  shapeDeclarationsV1,
  type AdvertisedToolSpecV1,
  type ToolSurface,
} from "./final-authoring-surface.js";
import {
  ownSourceTargetRequestV1,
  ownCallerSourceTargetBasisV1,
  SOURCE_TARGET_SCHEMA_V1,
  SOURCE_TARGET_REQUEST_SCHEMA_V1,
  CatalogFillShapeError,
  ownSourceTargetTemplateFillsV1,
  ownSourceTargetTemplateRefV1,
  ownSourceTargetBlueprintParamsV1,
  ownSourceTargetAttachmentDeclarationV1,
  ownSourceTargetHandleBaseV1,
  type SourceTargetAttachmentDeclarationV1,
  type SourceTargetV1,
  type SourceTargetRequestV1,
  type SourceTargetBasisV1,
  type SourceTargetResultV1,
  type SourceTargetDraftV1,
  type TargetSourceFileV1,
  type SourceTargetCatalogChangesV1,
  type SourceTargetCatalogInstanceQueryV1,
  type SourceTargetCatalogInstanceResultV1,
  type SourceTargetNfEditV1,
  type SourceTargetTemplateSetEntryV1,
  type SourceTargetTemplateQueryV1,
  type SourceTargetTemplateResultV1,
  type SourceTargetApplicationDryRunV1,
  isSourceDryRunV1,
  SOURCE_DRY_RUN_TOOLS_V1,
  unnamedCreateRootSlugV1,
} from "./source-target-contract.js";
import {
  CATALOG_ASSEMBLY_ID_PATTERN_V1,
  CATALOG_BLUEPRINT_PARAMS_SCHEMA_V1,
  CATALOG_INSTANCE_ID_PATTERN_V1,
  catalogFillsSchemaV1,
  HANDLE_BASE_SCHEMA_V1,
} from "./catalog-tool.schemas.js";
import {
  APPLICATION_CATALOG_DEFINITIONS_V1,
  APPLICATION_READ_REQUEST_PROPERTIES_V1,
  APPLICATION_READ_TOOL_NAME_V1,
  APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
  APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
  APPLICATION_WRITE_TOOL_NAME_V1,
  APPLICATION_FILL_USE_V1,
  APPLICATION_TEMPLATE_USE_V1,
  PROJECT_TARGET_HINT_V1,
  APPLICATION_PROGRAM_DRY_RUN_HINT_V1,
  applicationProgramRefusalV1,
  applicationReadRequestShapeErrorV1,
  applicationSelfReferencesNamedV1,
  ownApplicationReadRequestV1,
  ownApplicationWriteRequestV1,
  type ApplicationGraphReadV1,
  type ApplicationGraphV1,
  type ApplicationReadRequestV1,
  type ApplicationReadResultV1,
  type ApplicationWriteRequestV1,
} from "./application-projection-contract.js";

import {
  SOURCE_TARGET_PROGRAM_CREATE_BASIS_SCHEMA_V1,
  SOURCE_TARGET_RESULT_SCHEMAS_V1,
} from "./source-target-results.schemas.js";
import {
  AuthoringResultBoundError,
  authoringResultMcpWrapperBytes,
  isRecord,
  jsonDomainMcpResultV1,
  retainedDiagnosticItems,
  type JsonDomainMcpResultV1,
} from "./authoring-results-v2.js";
import { numberedLineV1 } from "./model-tool-text.js";
import {
  applicationWriteRewrittenNoticesV1,
  type ApplicationWriteRewriteRowV1,
} from "./application-write-rewrite.js";
export {
  SOURCE_TARGET_BASIS_SCHEMA_V1,
  SOURCE_TARGET_RESULT_SCHEMAS_V1,
} from "./source-target-results.schemas.js";

const UTF8 = new TextEncoder();
/** The notices a refused request of the tool carries beside its refusal: the rewrites it took first. */
const refusalNotices = new WeakMap<object, readonly GateDiagnostic[]>();
const MUTATIONS: Readonly<Record<string, SourceMutationAdapterV1>> = Object.freeze({
  apply_patch: PATCH_SOURCE_ADAPTER_V3,
  source_edit: SOURCE_EDIT_ADAPTER_V2,
});
const id = (prefix: string) => ({ type: "string", pattern: `^${prefix}:[0-9a-f]{32}$` });
const closed = (properties: object, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
/**
 * A person's approval of a `confirmation-required` result, as the agent relays it. Empty `reasons`
 * (a misfit-only result's) pass validation so that `relayedConfirmation` answers them: only the
 * person answers misfit rows.
 */
const CONFIRMATION_SCHEMA = closed({
  assessmentId: id("aa2_b3"),
  reasons: { type: "array", items: { type: "string" }, uniqueItems: true },
});
export interface SourceTargetToolObservationV1 {
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  readonly draftBasis: SourceTargetBasisV1;
  readonly draft: SourceTargetDraftV1;
  readonly files: readonly TargetSourceFileV1[];
  /** The same observation's accepted files (the `bash` tool's `/accepted`). */
  readonly acceptedFiles: readonly TargetSourceFileV1[];
  /**
   * The target's write membership over source paths: what a mutation of this target may write.
   * Read-only context files a host adds to `files` are outside it. Absent: `bash` writes nothing.
   */
  readonly allowsWrite?: (path: string) => boolean;
  /** Present only when facts correspond to clean accepted bytes. */
  readonly semantic?: SourceFactsV1;
  readonly semanticUnavailable?: GateDiagnostic;
  readonly execution?: {
    readonly admissionConfiguration: AdmissionConfigurationV1;
    readonly programProfile: InterpreterProfile | null;
    readonly modules: readonly SharedModuleProfile[];
  };
}
export interface SourceTargetToolHostV1 {
  observe(
    target: SourceTargetV1,
    attachmentKey: string,
    view: "draft" | "accepted",
  ): Promise<SourceTargetToolObservationV1>;
  /** An unnamed target arrives only with an ephemeral create basis (the surface names a durable one); the result names the minted program. */
  mutate(
    target: SourceTargetRequestV1,
    input: {
      readonly context: ToolInvocationContextV1;
      readonly basis?: SourceTargetBasisV1;
      /**
       * The observation's `draft.generation` and `draft.dirty`: a working draft that differs refuses
       * KST_SOURCE_TARGET_STALE `draft-moved`, terminal for the invocation, after its stored result is looked up.
       */
      readonly expectedDraft?: Pick<SourceTargetDraftV1, "generation" | "dirty">;
      /** A `b3:` id of the work that produced the request (a `bash` run), stored on the invocation's record for `recover` to compare. */
      readonly binding?: string;
      readonly adapter?: SourceMutationAdapterV1;
      readonly request?: unknown;
      readonly operation?:
        | "accept-draft"
        | "discard-draft"
        | "set-program-profile"
        | "set-program-attachment"
        | "fill-template"
        | "catalog-instance-create-set"
        | "catalog-instance-detach"
        | "catalog-instance-update"
        | "catalog-instance-remove"
        | "catalog-assembly-update"
        | "catalog-assembly-detach"
        | "catalog-assembly-remove"
        | "nf-edit"
        | "application-write"
        | "application-draft";
      /** `nf-edit` (host callers only): the element edit or the collection field add to save. */
      readonly nfEdit?: SourceTargetNfEditV1;
      /**
       * `application-write` (host callers; the classifier's several-targets save): the owned batch,
       * saved as one revision in order. `application-draft` (the classifier's recipe expansion):
       * written into the clean working draft instead, nothing saved.
       */
      readonly applicationWrite?: ApplicationWriteRequestV1;
      /** `application-write` from the `application_write` tool: a write a batch cannot run takes the catalog path. */
      readonly routable?: true;
      /** `application-write` from the `application_write` tool: the rewrites it took before owning the request. */
      readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
      /** `catalog-instance-update`, `-detach` and `-remove`: the template instance's id. */
      readonly instanceId?: string;
      /** `catalog-assembly-update`, `-detach` and `-remove`: the assembly's own id. */
      readonly assemblyId?: string;
      /** `catalog-assembly-detach`: release only this part's membership. */
      readonly assemblyPart?: string;
      /** `catalog-instance-remove` and `catalog-assembly-remove`: the collections the removed code declares go too. */
      readonly collections?: "remove";
      /** `catalog-instance-update` and `catalog-assembly-update`: the request's changes; the catalog-instance module decides which its object takes. */
      readonly catalogChanges?: SourceTargetCatalogChangesV1;
      readonly programProfile?: InterpreterProfile | null;
      /** `set-program-attachment`: the declaration to save, or null to clear it. */
      readonly programAttachment?: SourceTargetAttachmentDeclarationV1 | null;
      readonly templateFill?: SourceTargetTemplateSetEntryV1;
      /** `catalog-instance-create-set` (host callers only): several fills as one change. */
      readonly templateFills?: readonly SourceTargetTemplateSetEntryV1[];
      /**
       * Write to the working draft and never save (a classifier handoff turn); `accept-draft` and
       * `discard-draft` ignore it. Profile changes refuse KST_DRAFT_TURN_WRITE_REFUSED.
       */
      readonly draftOnly?: boolean;
      /**
       * Host callers only (`await_program`'s template form): save while the conversation's
       * draft-only mode holds, and leave the mode held. No tool sets it.
       */
      readonly saveDirectly?: true;
      /** Catalog creates and updates, `application-write` and `accept_draft` on a project target: the saved revision's metadata, as source_edit takes it. */
      readonly metadata?: RevisionMetadataInputV1;
      readonly confirmation?: AuthoringConfirmationV3;
      /** `apply_patch` and `accept_draft`: the agent's declared renames, in canonical order. */
      readonly renames?: readonly ShapeRename[];
      /** `accept_draft`: the agent's answers to the rename questions its save asked, by question id. */
      readonly renameAnswers?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
    },
  ): Promise<SourceTargetResultV1>;
  /**
   * The stored result of this invocation, or the save its commit point recorded (`uncertain` when
   * the commit point cannot say); null when neither knows it. A host calls it before running work
   * whose result the invocation's mutation records. With `binding`, a record bound to other work
   * (or to none) throws the TypeError a changed retry throws.
   */
  recover(
    target: SourceTargetV1,
    invocationId: ToolInvocationContextV1["invocationId"],
    binding?: string,
  ): Promise<SourceTargetResultV1 | null>;
  preview?(
    target: SourceTargetV1,
    input: {
      readonly attachmentKey: string;
      readonly basis?: SourceTargetBasisV1;
      /** As `mutate` checks it: a working draft that differs refuses KST_SOURCE_TARGET_STALE `draft-moved`. */
      readonly expectedDraft?: Pick<SourceTargetDraftV1, "generation" | "dirty">;
      readonly adapter: SourceMutationAdapterV1;
      readonly request: unknown;
    },
  ): Promise<Readonly<Record<string, unknown>>>;
  /**
   * Runs before a `dryRun` is assessed, so it waits where the write waits and refuses where the write
   * refuses whatever it proposes.
   */
  admitDryRun?(target: SourceTargetV1): Promise<void>;
  /** `application_write` with `dryRun`: what `mutate` would report for this request, changing nothing. */
  dryRunApplicationWrite?(
    target: SourceTargetV1,
    input: {
      readonly context: ToolInvocationContextV1;
      readonly basis?: SourceTargetBasisV1;
      readonly applicationWrite: ApplicationWriteRequestV1;
      /** As `mutate` takes it. */
      readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
      readonly draftOnly?: boolean;
      readonly metadata?: RevisionMetadataInputV1;
      readonly confirmation?: AuthoringConfirmationV3;
    },
  ): Promise<SourceTargetApplicationDryRunV1>;
  /** Template instances of a source target: every instance, or one by its id. */
  instances?(
    target: SourceTargetV1,
    input: {
      readonly attachmentKey: string;
      readonly query: Extract<SourceTargetCatalogInstanceQueryV1, { kind: "list" | "read" }>;
    },
  ): Promise<{
    readonly basis: SourceTargetBasisV1;
    readonly draftBasis: SourceTargetBasisV1;
    readonly draft: SourceTargetDraftV1;
    readonly result: SourceTargetCatalogInstanceResultV1;
  }>;
  /** Assemblies of a source target: every assembly, or one by its own id. */
  assemblies?(
    target: SourceTargetV1,
    input: {
      readonly attachmentKey: string;
      readonly query: Extract<
        SourceTargetCatalogInstanceQueryV1,
        { kind: "assembly-list" | "assembly-read" }
      >;
    },
  ): Promise<{
    readonly basis: SourceTargetBasisV1;
    readonly draftBasis: SourceTargetBasisV1;
    readonly draft: SourceTargetDraftV1;
    readonly result: SourceTargetCatalogInstanceResultV1;
  }>;
  /**
   * `application_read`: the project's application
   * projection at this conversation's observed accepted basis, or the coded refusal (a dirty
   * draft, an unsettled or stale basis, a stale cursor, an unknown node). Absent: the tool refuses KST_INTERNAL_FAULT.
   */
  applicationProjection?(
    target: SourceTargetV1,
    input: { readonly attachmentKey: string; readonly request: ApplicationReadRequestV1 },
  ): Promise<
    | {
        readonly kind: "read";
        readonly basis: SourceTargetBasisV1;
        readonly draftBasis: SourceTargetBasisV1;
        readonly draft: SourceTargetDraftV1;
        readonly result: ApplicationReadResultV1;
      }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * The same read at the accepted head with no attachment: no conversation's draft basis
   * moves. For host callers (Helm, the classifier); no tool dispatches it.
   */
  applicationProjectionPeek?(
    target: SourceTargetV1,
    input: { readonly request: ApplicationReadRequestV1 },
  ): Promise<
    | {
        readonly kind: "read";
        readonly basis: SourceTargetBasisV1;
        readonly result: ApplicationReadResultV1;
      }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * The whole application graph at this conversation's observed basis, from the same entry and
   * with the same refusals as `applicationProjection`.
   * For host callers (the classifier); no tool dispatches it.
   */
  applicationGraph?(
    target: SourceTargetV1,
    input: { readonly attachmentKey: string },
  ): Promise<
    | {
        readonly kind: "read";
        readonly basis: SourceTargetBasisV1;
        readonly draftBasis: SourceTargetBasisV1;
        readonly draft: SourceTargetDraftV1;
        readonly graph: ApplicationGraphV1;
      }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * The whole application graph at the accepted head with every area diagnostic:
   * no conversation's draft basis moves. For Helm; no tool dispatches it.
   */
  applicationGraphPeek?(
    target: SourceTargetV1,
  ): Promise<
    | ({ readonly kind: "read" } & ApplicationGraphReadV1)
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /** Template catalog of a source target at this conversation's observed basis. */
  templates?(
    target: SourceTargetV1,
    input: { readonly attachmentKey: string; readonly query: SourceTargetTemplateQueryV1 },
  ): Promise<{
    readonly basis: SourceTargetBasisV1;
    readonly draftBasis: SourceTargetBasisV1;
    readonly draft: SourceTargetDraftV1;
    readonly result: SourceTargetTemplateResultV1;
  }>;
}

export const RESOLVE_TARGET_KINDS_V1 = Object.freeze([
  "jsx-site",
  "component",
  "declaration",
  "route",
] as const);
export type ResolveTargetKindV1 = (typeof RESOLVE_TARGET_KINDS_V1)[number];
export interface ResolveTargetRequestV1 {
  /** The user's words for the site, for example "the archive button". */
  readonly description: string;
  readonly kind?: ResolveTargetKindV1;
  /** Exact module path that narrows the candidates. */
  readonly module?: string;
}
export interface ResolveTargetMatchV1 {
  /** The authenticated roster address, or the route address. */
  readonly address: AuthoredSiteAddress | import("./source-facts.js").SourceRouteRefV1;
  readonly probability: number;
  readonly kind: ResolveTargetKindV1;
  readonly label: string;
  readonly module: { readonly path: string; readonly sourceHash: `b3:${string}` };
  readonly component?: { readonly kind: "component"; readonly path: string; readonly name: string };
}
/**
 * `address` and `name` are deterministic (an exact address or a unique exact name); `classifier` is one
 * classifier Choice, or up to three for `jsx-site` (a shortlist, then a component and its elements);
 * `no-candidates` means the target has no site of the requested kind and module.
 */
export interface ResolveTargetResultV1 {
  readonly outcome: "resolved" | "ambiguous" | "none-fits";
  readonly decidedBy: "address" | "name" | "classifier" | "no-candidates";
  /** Ranked; one for resolved, two for ambiguous, none for none-fits. */
  readonly matches: readonly ResolveTargetMatchV1[];
  /** The classifier's probability that no option fits, from the last question it answered; null when the classifier was not asked. */
  readonly noneFits: number | null;
  /** Candidate sites the questions covered: the first question's options, or every candidate once the search continued past a partial shortlist; 0 when the classifier was not asked. */
  readonly offered: number;
}
/** Host helper behind resolve_target: candidates come from the observation it is given. Throws coded refusals. */
export type SourceTargetResolveTargetPortV1 = (input: {
  readonly observation: SourceTargetToolObservationV1;
  readonly request: ResolveTargetRequestV1;
  /**
   * A candidate filter: only these components are
   * component candidates, an address handle's included; candidates of other kinds are not filtered.
   * The classifier's component placement passes it on overflow; Pi's tool passes none.
   */
  readonly components?: readonly SourceComponentRefV1[];
  /** The tool call's cancellation (Pi Stop or tool abort). */
  readonly signal?: AbortSignal;
}) => Promise<ResolveTargetResultV1>;
export const RESOLVE_TARGET_TOOL_SPEC_V1: AdvertisedToolSpecV1 = Object.freeze({
  name: "resolve_target",
  description: toolDescription("resolve_target"),
  inputSchema: closed(
    {
      description: {
        type: "string",
        minLength: 1,
        maxLength: 1000,
        description: fieldText("resolve-words"),
      },
      kind: { enum: [...RESOLVE_TARGET_KINDS_V1] },
      module: {
        type: "string",
        minLength: 1,
        maxLength: 512,
        description: fieldText("resolve-module"),
      },
    },
    ["description"],
  ),
});
/**
 * `attachment_save`: one attachment the user sent in this Helm chat, saved by its id to an asset
 * path under `src/` or `public/` as one revision. A Helm chat's extension beside the source tools:
 * `compileConversationGrant` grants it only to a Helm chat with no row owner that targets the
 * project, and `attachment-save.ts` serves it.
 */
export const ATTACHMENT_SAVE_TOOL_SPEC_V1: AdvertisedToolSpecV1 = Object.freeze({
  name: "attachment_save",
  description: toolDescription("attachment_save"),
  inputSchema: closed({
    attachment: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: fieldText("attachment-save-id"),
    },
    path: {
      type: "string",
      minLength: 1,
      maxLength: 512,
      description: fieldText("attachment-save-path"),
    },
  }),
  outputSchema: {
    type: "object",
    required: ["revision", "status", "path", "diagnostics"],
    properties: {
      revision: { const: 1 },
      status: { type: "string" },
      path: { type: "string" },
      reload: { type: "string" },
      diagnostics: { type: "array", items: { type: "object" } },
    },
  },
});
function ownResolveTargetRequestV1(request: Record<string, unknown>): ResolveTargetRequestV1 {
  const { description, kind, module, ...extra } = request;
  if (Object.keys(extra).length !== 0)
    throw new TypeError("resolve_target takes description, kind and module");
  if (typeof description !== "string" || description.trim() === "" || description.length > 1000) {
    throw new TypeError("resolve_target.description must be 1 to 1000 characters");
  }
  if (kind !== undefined && !(RESOLVE_TARGET_KINDS_V1 as readonly unknown[]).includes(kind)) {
    throw new TypeError("resolve_target.kind must be jsx-site, component, declaration or route");
  }
  if (
    module !== undefined &&
    (typeof module !== "string" || module === "" || module.length > 512)
  ) {
    throw new TypeError("resolve_target.module must be a module path");
  }
  return Object.freeze({
    description: description.trim(),
    ...(kind === undefined ? {} : { kind: kind as ResolveTargetKindV1 }),
    ...(module === undefined ? {} : { module: module as string }),
  });
}

/** `application_read`: project targets only. */
const APPLICATION_READ_TOOL_SPEC: AdvertisedToolSpecV1 = Object.freeze({
  name: "application_read" satisfies typeof APPLICATION_READ_TOOL_NAME_V1,
  description: toolDescription("application_read"),
  inputSchema: closed({ ...APPLICATION_READ_REQUEST_PROPERTIES_V1 }, []),
});
const CATALOG_METADATA_SCHEMA = {
  ...REVISION_METADATA_INPUT_SCHEMA_V1,
  description: fieldText("accept-metadata"),
};
const isMutation = (name: string): boolean =>
  Object.hasOwn(MUTATIONS, name) ||
  name === "accept_draft" ||
  name === "discard_draft" ||
  name === "set_program_profile" ||
  name === "set_program_attachment" ||
  name === APPLICATION_WRITE_TOOL_NAME_V1;
const LIFECYCLE = new Set(["set_program_profile", "set_program_attachment"]);
const UNNAMED_MUTATION =
  "target.programId is missing and the call has no basis. An edit names its program by Program ID. A source edit creates a program " +
  'with basis {kind:"program",intent:"create",head:null} and may omit programId: the Program ID is the slug of its one ' +
  'karst-programs/<slug>/ root, or with persistence:"ephemeral" in the basis the host mints the ID from that slug';
const UNNAMED_OBSERVATION =
  "target.programId is missing. This call names an existing program by its Program ID; only a create omits it";
const ATTACHMENT_ANCHOR_SCHEMA = {
  anyOf: [
    { type: "string", minLength: 1 },
    closed({ rosterId: { type: "string" }, ref: { type: "object" } }),
  ],
  description: fieldText("attachment-anchor"),
};
const ATTACHMENT_ENTRY_SCHEMA = closed({
  modulePath: { type: "string", minLength: 1 },
  exportName: { type: "string", minLength: 1 },
});
const ATTACHMENT_OPERATION_FIELDS = {
  operationId: {
    type: "string",
    pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
    maxLength: 64,
    description: fieldText("attachment-operation-id"),
  },
  priority: {
    type: "integer",
    minimum: 0,
    description: fieldText("attachment-priority"),
  },
  anchor: ATTACHMENT_ANCHOR_SCHEMA,
  entry: ATTACHMENT_ENTRY_SCHEMA,
};
const ATTACHMENT_DECLARATION_SCHEMA = {
  oneOf: [
    { type: "null" },
    closed({
      operations: {
        type: "array",
        minItems: 1,
        maxItems: 64,
        items: {
          oneOf: [
            closed(
              { ...ATTACHMENT_OPERATION_FIELDS, kind: { enum: ["insert-before", "insert-after"] } },
              ["operationId", "kind", "anchor", "entry"],
            ),
            closed(
              {
                ...ATTACHMENT_OPERATION_FIELDS,
                kind: { const: "replace-handler" },
                event: {
                  type: "string",
                  pattern: "^on[A-Z]",
                  description: fieldText("attachment-event"),
                },
              },
              ["operationId", "kind", "anchor", "entry", "event"],
            ),
          ],
        },
      },
    }),
  ],
};
/**
 * A child slot accepting more templates than this lists none. Nearly every library template fits a
 * RecordList action slot, so three such lists were half of a 16 KB read, repeating template_search.
 */
const LISTED_CHILD_TEMPLATES_LIMIT = 8;

const withoutLongTemplateList = (row: unknown): unknown => {
  const slot = row as { readonly kind: string; readonly candidates?: readonly unknown[] };
  if (slot.kind !== "child-template" && slot.kind !== "child-list") return slot;
  if ((slot.candidates?.length ?? 0) <= LISTED_CHILD_TEMPLATES_LIMIT) return slot;
  const { candidates: _candidates, ...listless } = slot;
  return { ...listless, anyTemplate: true };
};

/** A description's first sentence: what a template is, where the rest says how to use it. */
const firstSentence = (text: string): string =>
  /^.+?[.!?](?=\s+[A-Z`"(]|\s*$)/su.exec(text)?.[0] ?? text;
/** `template_read` also names a library blueprint or recipe. */
const CATALOG_REF_SCHEMA = {
  oneOf: [
    APPLICATION_TEMPLATE_USE_V1,
    closed({ blueprint: { type: "string", minLength: 1 } }),
    closed({ recipe: { type: "string", minLength: 1 } }),
  ],
  description: fieldText("catalog-read-template"),
};
const BLUEPRINT_PARAMS_SCHEMA = CATALOG_BLUEPRINT_PARAMS_SCHEMA_V1;
/** A read tool's id argument; the description names the tool that takes the other object's id, as the refusal of one does. */
const INSTANCE_ID_SCHEMA = {
  type: "string",
  pattern: CATALOG_INSTANCE_ID_PATTERN_V1.source,
  description: fieldText("catalog-instance-id"),
};
const ASSEMBLY_ID_SCHEMA = {
  type: "string",
  pattern: CATALOG_ASSEMBLY_ID_PATTERN_V1.source,
  description: fieldText("catalog-assembly-id"),
};
const TEMPLATE_FILLS_SCHEMA = {
  ...catalogFillsSchemaV1(APPLICATION_FILL_USE_V1),
  description: fieldText("catalog-read-fills"),
};
/**
 * `application_write`'s and `template_read`'s requests, declared together: a shape they use more
 * than once is named, and application_write's description declares it; template_read's fill and
 * template are application_write's shapes.
 */
const SHARED_SHAPE_INPUT_SCHEMAS = namedShapesV1({
  application_write: {
    ...closed(
      {
        ...APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
        metadata: {
          ...CATALOG_METADATA_SCHEMA,
          description: fieldText("application-metadata"),
        },
        confirmation: CONFIRMATION_SCHEMA,
      },
      ["operations"],
    ),
    $defs: APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
  },
  template_read: {
    ...closed(
      {
        template: CATALOG_REF_SCHEMA,
        fills: TEMPLATE_FILLS_SCHEMA,
        params: BLUEPRINT_PARAMS_SCHEMA,
      },
      ["template"],
    ),
    $defs: APPLICATION_CATALOG_DEFINITIONS_V1,
  },
});
/** `application_write`: the project's batches, and one routable entry on a program. */
const APPLICATION_WRITE_TOOL_SPEC: AdvertisedToolSpecV1 = Object.freeze({
  name: "application_write" satisfies typeof APPLICATION_WRITE_TOOL_NAME_V1,
  description: toolDescription("application_write", {
    values: { shapes: shapeDeclarationsV1(SHARED_SHAPE_INPUT_SCHEMAS.application_write) },
  }),
  inputSchema: SHARED_SHAPE_INPUT_SCHEMAS.application_write,
});
const RENAME_NAME = { type: "string", minLength: 1 };
/**
 * Declared renames: a removed field or collection whose values move to an added one.
 * Each answers the rename question it settles; `entity` names a field's collection after the save.
 */
const RENAME_SCHEMAS = {
  fieldRenames: {
    type: "array",
    minItems: 1,
    items: closed({ entity: RENAME_NAME, from: RENAME_NAME, to: RENAME_NAME }, [
      "entity",
      "from",
      "to",
    ]),
    description: fieldText("patch-field-renames"),
  },
  entityRenames: {
    type: "array",
    minItems: 1,
    items: closed({ from: RENAME_NAME, to: RENAME_NAME }, ["from", "to"]),
    description: fieldText("patch-entity-renames"),
  },
};
/** Tools whose save takes declared renames. */
const RENAMING_TOOLS = new Set(["apply_patch", "accept_draft"]);
/** Answers to rename questions by question id, as `restore_revision` takes them. */
const RENAME_ANSWERS_SCHEMA = {
  type: "object",
  minProperties: 1,
  maxProperties: HISTORY_SHAPE_RENAME_QUESTIONS_MAX,
  additionalProperties: {
    anyOf: [
      closed({ action: { const: "rename" }, to: RENAME_NAME }, ["action", "to"]),
      closed({ action: { const: "unrelated" } }, ["action"]),
    ],
  },
  description: fieldText("accept-renames"),
};
/**
 * The declared renames of a request as one canonical list: entity renames by `from`, then field
 * renames by collection and `from`. Shapes the schema does not allow refuse KST_SHAPE_RENAMES_INVALID. A streamed
 * source preview declares them as the save does.
 */
export function declaredRenames(
  fieldRenames: unknown,
  entityRenames: unknown,
): readonly ShapeRename[] | undefined {
  if (fieldRenames === undefined && entityRenames === undefined) return undefined;
  const rows = (value: unknown, field: string, keys: readonly string[]) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length === 0)
      throw shapeRenameRefusal("malformed", `${field} must be a non-empty array`);
    return value.map((row: unknown, index) => {
      if (
        !isRecord(row) ||
        Object.keys(row).length !== keys.length ||
        keys.some((key) => typeof row[key] !== "string")
      ) {
        throw shapeRenameRefusal(
          "malformed",
          `${field}[${index}] must be {${keys.join(", ")}} names`,
        );
      }
      return row as Readonly<Record<string, string>>;
    });
  };
  const entities = rows(entityRenames, "entityRenames", ["from", "to"])
    .map((row) => ({ kind: "entity" as const, from: row.from!, to: row.to! }))
    .sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
  const fields = rows(fieldRenames, "fieldRenames", ["entity", "from", "to"])
    .map((row) => ({ kind: "field" as const, entity: row.entity!, from: row.from!, to: row.to! }))
    .sort((left, right) =>
      left.entity < right.entity
        ? -1
        : left.entity > right.entity
          ? 1
          : left.from < right.from
            ? -1
            : left.from > right.from
              ? 1
              : 0,
    );
  return [...entities, ...fields];
}
/**
 * An instance record as `template_instance_read` serves it: without `prints` and `privateNames`,
 * which only the filler and Helm read. The model restates fills, never print paths or binder names.
 */
function servedInstanceRecord({
  prints: _prints,
  privateNames: _privateNames,
  ...record
}: InstanceRecordV1): InstanceRecordV1 {
  return record;
}

/**
 * A catalog tool's own id: template-instance tools take `i:` ids and assembly tools `a:` ids. An
 * id of the other class refuses naming the tool that takes it.
 */

function catalogId(tool: string, value: unknown): string {
  const assembly = tool.startsWith("assembly_");
  if (
    typeof value === "string" &&
    (assembly ? CATALOG_ASSEMBLY_ID_PATTERN_V1 : CATALOG_INSTANCE_ID_PATTERN_V1).test(value)
  )
    return value;
  const expected = assembly ? "an assembly id (a:…)" : "a template-instance id (i:…)";
  const counterpart = assembly
    ? tool.replace("assembly_", "template_instance_")
    : tool.replace("template_instance_", "assembly_");
  throw user(
    typeof value === "string" &&
      (assembly ? CATALOG_INSTANCE_ID_PATTERN_V1 : CATALOG_ASSEMBLY_ID_PATTERN_V1).test(value)
      ? `${tool} takes ${expected}; ${value} is ${assembly ? "a template-instance" : "an assembly"} id, which ${counterpart} takes`
      : `${tool} requires id, ${expected}`,
    undefined,
    undefined,
    { component: tool, reason: "request-shape", field: "id", expected },
  );
}
/** A `{blueprint}` or `{recipe}` reference by its field; any other value is decoded as a template reference. */
function isLibraryRef<F extends "blueprint" | "recipe">(
  value: unknown,
  field: F,
): value is { readonly [K in F]: string } {
  if (value === null || typeof value !== "object" || !Object.hasOwn(value, field)) return false;
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).length !== 1 ||
    typeof row[field] !== "string" ||
    (row[field] as string).length === 0
  ) {
    throw new TypeError(`template.${field} must be the only field, a non-empty ${field} name`);
  }
  return true;
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, row: unknown) =>
    row !== null && typeof row === "object" && !Array.isArray(row)
      ? Object.fromEntries(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : row,
  );
}
function user(
  message: string,
  code = "KST_SOURCE_REQUEST_INVALID",
  repair = "fix-source-request",
  params: Record<string, unknown> = { component: "source-target", reason: "request-shape" },
): Error {
  return Object.assign(new Error(message), { code, fault: "user", repair: { id: repair, params } });
}
/**
 * The agent relays a person's approval of policy reasons; it never answers misfit rows. A
 * relayed confirmation carrying choices or misfits, or no reasons (only misfits asked),
 * refuses before anything is assessed; the person answers in Helm or with `karst confirm`.
 */
function relayedConfirmation(value: unknown, tool: string): AuthoringConfirmationV3 {
  const field = !isRecord(value)
    ? undefined
    : Object.hasOwn(value, "choices")
      ? "choices"
      : Object.hasOwn(value, "misfits")
        ? "misfits"
        : Array.isArray(value.reasons) && value.reasons.length === 0
          ? "reasons"
          : undefined;
  if (field !== undefined) {
    throw user(
      `${tool} cannot answer misfit rows: only the person chooses what happens to them, in Studio or with karst confirm <operationId> --choices`,
      undefined,
      undefined,
      { component: tool, reason: "unsupported-field", field: `confirmation.${field}` },
    );
  }
  return ownAuthoringConfirmationV3(value);
}
/**
 * Fields a result too large sheds first: `repeat`, a note on earlier results, and the fields the
 * agent can read again from the source.
 */
const SHED_MUTATION_FIELDS = ["repeat", "modules", "replacements"] as const;
/** What a mutation result keeps when nothing else fits: what happened, to what, on which basis. */
const MATERIAL_MUTATION_FIELDS = [
  "revision",
  "target",
  "basis",
  "status",
  "outcome",
  "draft",
  "savedBasis",
  "rendered",
  "persistence",
  "settledHead",
  "savedHead",
  "rebasedRoot",
  "confirmation",
  "instance",
  "assembly",
] as const;
type MutationValue = Readonly<Record<string, unknown>> & {
  /** An `application_write` dry run has `outcome` instead, and fits as the write it reports does. */
  readonly status?: string;
  readonly diagnostics: readonly GateDiagnostic[];
};
const isMutationValue = (value: unknown): value is MutationValue =>
  isRecord(value) && typeof value.status === "string" && Array.isArray(value.diagnostics);
/**
 * A one-entry write's material entry: its `index`, `outcome` and the ids of what it changed. A large
 * `removal` or `parts` sheds, so a saved write stays saved. A longer batch sheds `entries` whole, as a
 * row per entry could itself pass the bound.
 */
function materialEntry(
  value: MutationValue,
):
  | { readonly entry: Readonly<Record<string, unknown>>; readonly shed: readonly string[] }
  | undefined {
  if (!Array.isArray(value.entries) || value.entries.length !== 1) return undefined;
  const row = value.entries[0] as Readonly<Record<string, unknown>>;
  const id = (field: string) => {
    const named = row[field];
    return isRecord(named) && typeof named.id === "string" ? { [field]: { id: named.id } } : {};
  };
  const entry = {
    index: row.index,
    outcome: row.outcome,
    ...id("instance"),
    ...id("assembly"),
  };
  return {
    entry,
    shed: Object.keys(row)
      .filter((field) => !["index", "outcome"].includes(field))
      .filter((field) => !Object.hasOwn(entry, field))
      .map((field) => `entries[0].${field}`),
  };
}
/**
 * A mutation result too large for the wrapper, made to fit as `frame` sends it: `repeat`, `modules`
 * and `replacements` go first, then diagnostics from the end, reserved rows kept and a refused result
 * keeping one (as `boundDiagnostics` does for revision 2); last, only the material fields remain.
 * `omitted` says what went, with what an earlier fit of the same result left out (a result framed
 * again with `rendered`). A mutation that sheds `modules` keeps their paths in `paths`. A change the
 * host saved is never reported as refused (#1155). Undefined when the material fields alone do not
 * fit.
 */
function fittedMutation(
  value: MutationValue,
  frame: (mutation: Readonly<Record<string, unknown>>) => unknown = (mutation) => mutation,
): JsonDomainMcpResultV1 | undefined {
  const { diagnostics } = value;
  const earlier = value.omitted as SourceTargetResultV1["omitted"];
  const attempt = (
    base: Readonly<Record<string, unknown>>,
    fields: readonly string[],
    count: number,
  ): JsonDomainMcpResultV1 | undefined => {
    const items = retainedDiagnosticItems(diagnostics, count);
    try {
      return jsonDomainMcpResultV1(
        frame({
          ...base,
          diagnostics: items,
          omitted: {
            fields: [...new Set([...(earlier?.fields ?? []), ...fields])],
            diagnostics: (earlier?.diagnostics ?? 0) + diagnostics.length - items.length,
          },
        }),
      );
    } catch (error) {
      if (error instanceof AuthoringResultBoundError) return undefined;
      throw error;
    }
  };
  const shed: readonly string[] = SHED_MUTATION_FIELDS.filter((field) =>
    Object.hasOwn(value, field),
  );
  // A dry run's `previewed` arm has no `paths`; a mutation's shed modules stay named there.
  const modules =
    value.status !== undefined && shed.includes("modules")
      ? (value.modules as NonNullable<SourceTargetResultV1["modules"]>)
      : undefined;
  const rest = {
    ...Object.fromEntries(Object.entries(value).filter(([field]) => !shed.includes(field))),
    ...(modules === undefined
      ? {}
      : {
          paths: [
            ...new Set([
              ...((value.paths as readonly string[] | undefined) ?? []),
              ...modules.map((module) => module.path),
            ]),
          ],
        }),
  };
  const minimum =
    value.status === "refused" || value.outcome === "refused" ? Math.min(1, diagnostics.length) : 0;
  // Fewer rows never take more bytes, so the longest prefix that fits is found by halving.
  let best = attempt(rest, shed, diagnostics.length);
  for (let low = minimum, high = diagnostics.length - 1; best === undefined && low <= high;) {
    const middle = Math.floor((low + high) / 2);
    const fitted = attempt(rest, shed, middle);
    if (fitted === undefined) {
      high = middle - 1;
      continue;
    }
    best = fitted;
    for (low = middle + 1; low <= high;) {
      const next = Math.floor((low + high) / 2);
      const more = attempt(rest, shed, next);
      if (more === undefined) high = next - 1;
      else {
        best = more;
        low = next + 1;
      }
    }
  }
  if (best !== undefined) return best;
  const kept = materialEntry(value);
  const material = {
    ...Object.fromEntries(
      MATERIAL_MUTATION_FIELDS.filter((field) => Object.hasOwn(value, field)).map((field) => [
        field,
        value[field],
      ]),
    ),
    ...(kept === undefined ? {} : { entries: [kept.entry] }),
  };
  return attempt(
    material,
    [
      ...Object.keys(value).filter(
        (field) =>
          field !== "diagnostics" && field !== "omitted" && !Object.hasOwn(material, field),
      ),
      ...(kept?.shed ?? []),
    ],
    minimum,
  );
}
function wrapper(
  value: unknown,
  readTool?: "application_read",
  dryRunOfWrite = false,
): JsonDomainMcpResultV1 {
  try {
    return jsonDomainMcpResultV1(value);
  } catch (error) {
    if (!(error instanceof AuthoringResultBoundError)) throw error;
    // A mutation result, or one a recovery returns inside its own result.
    const fitted = dryRunOfWrite
      ? fittedMutation(value as MutationValue)
      : isMutationValue(value)
        ? fittedMutation(value)
        : isRecord(value) && isMutationValue(value.result)
          ? fittedMutation(value.result, (result) => ({ ...value, result }))
          : null;
    if (fitted === undefined) {
      throw Object.assign(new Error("A mutation result's material facts exceed the result bound"), {
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        repair: { id: "report-system-fault", params: { reason: "mutation-result-bytes" } },
      });
    }
    if (fitted !== null) return fitted;
    throw user(
      readTool === APPLICATION_READ_TOOL_NAME_V1
        ? "This application_read result exceeds its byte bound even with a single edge or node; source_read reads the node's source"
        : "The complete result exceeds its byte bound; request fewer facts or shorter source ranges",
      "KST_SOURCE_TARGET_READ_TOO_LARGE",
      "narrow-read",
      {
        component: readTool ?? "source-target",
        reason: "result-bytes",
        limit: PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes,
        actual: authoringResultMcpWrapperBytes(value),
      },
    );
  }
}
/** `recover_write`'s output-schema check, compiled at the first recovery (the SDK's validator loads then). */
let recoveredConforms: ((value: unknown) => boolean) | undefined;
/** Whether a framed `recover_write` result conforms to the output schema its client checks. */
export async function recoveredWriteConformsV1(structuredContent: unknown): Promise<boolean> {
  if (recoveredConforms === undefined) {
    const { lazyJsonSchemaValidator } = await import("./lazy-json-schema-validator.js");
    const validate = lazyJsonSchemaValidator().getValidator(
      SOURCE_TARGET_RESULT_SCHEMAS_V1.recover_write as never,
    );
    recoveredConforms = (value) => validate(value).valid;
  }
  return recoveredConforms(structuredContent);
}
/** The fields a mutation result keeps when only what happened can be reported. */
const ENVELOPE_MUTATION_FIELDS = [
  "revision",
  "target",
  "basis",
  "status",
  "draft",
  "savedBasis",
  "persistence",
  "settledHead",
  "savedHead",
] as const;
/**
 * A settled mutation's result in the forms that report only what happened, each with `omitted`
 * naming what it left out: its material fields (its one entry's index, outcome and ids, and its
 * diagnostics), then its envelope alone.
 */
function reducedMutations(
  value: Readonly<Record<string, unknown>>,
): readonly Readonly<Record<string, unknown>>[] {
  const present = (field: string) => Object.hasOwn(value, field) && value[field] !== undefined;
  const diagnostics = Array.isArray(value.diagnostics) ? value.diagnostics : [];
  const earlier = value.omitted as SourceTargetResultV1["omitted"];
  const keep = (
    fields: readonly string[],
    kept: Readonly<Record<string, unknown>>,
    shed: readonly string[] = [],
  ) => {
    const reduced = {
      ...Object.fromEntries(fields.filter(present).map((field) => [field, value[field]])),
      ...kept,
    };
    return {
      ...reduced,
      omitted: {
        fields: [
          ...new Set([
            ...(earlier?.fields ?? []),
            ...Object.keys(value).filter(
              (field) =>
                present(field) &&
                field !== "diagnostics" &&
                field !== "omitted" &&
                !Object.hasOwn(reduced, field),
            ),
            ...shed,
          ]),
        ],
        diagnostics:
          (earlier?.diagnostics ?? 0) +
          diagnostics.length -
          (reduced.diagnostics as readonly unknown[]).length,
      },
    };
  };
  const entry = isMutationValue(value) ? materialEntry(value) : undefined;
  return [
    keep(
      MATERIAL_MUTATION_FIELDS,
      { diagnostics, ...(entry === undefined ? {} : { entries: [entry.entry] }) },
      entry?.shed,
    ),
    keep(ENVELOPE_MUTATION_FIELDS, { diagnostics: [] }),
  ];
}
/**
 * A settled mutation's result as its write tool serves it: `build()`, or, when building throws, its
 * material fields; a form whose material fields exceed the result bound is sent as its envelope.
 * The host already saved (or drafted, or refused) it, so an error here must not reach the model as
 * a refusal of its request: the status stays, and `omitted` names what went.
 */
async function servedWrite(
  result: SourceTargetResultV1,
  build: () => Readonly<Record<string, unknown>> | Promise<Readonly<Record<string, unknown>>>,
): Promise<JsonDomainMcpResultV1> {
  let served: Readonly<Record<string, unknown>> | undefined;
  try {
    served = await build();
  } catch {
    served = undefined;
  }
  const value = served ?? (result as unknown as Readonly<Record<string, unknown>>);
  const [material, envelope] = reducedMutations(value);
  try {
    return wrapper(served ?? material!);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "KST_INTERNAL_FAULT") throw error;
    return wrapper(envelope!);
  }
}
/**
 * `recover_write`'s result for a settled invocation. A write whose result the client refused (it
 * does not conform to the tool's output schema) fails its call, and the bridge keeps its recovery
 * record; served the same way here, the recovery would fail too, and the conversation could never
 * write again. So a recovered result whose served form throws or does not conform is served in its
 * reduced forms (`reducedMutations`), the first that conforms: what happened is reported, and the
 * record settles. One whose envelope does not conform either is KST_INTERNAL_FAULT
 * `mutation-result-schema`.
 */
async function recoveredWriteResult(
  target: SourceTargetV1,
  result: SourceTargetResultV1,
  projectTarget: boolean,
): Promise<JsonDomainMcpResultV1> {
  const sent = async (mutation: Readonly<Record<string, unknown>>) => {
    try {
      const framed = wrapper({ revision: 1, target, outcome: "recovered", result: mutation });
      return (await recoveredWriteConformsV1(framed.structuredContent)) ? framed : undefined;
    } catch {
      return undefined;
    }
  };
  let served: Readonly<Record<string, unknown>> | undefined;
  try {
    served = applicationWriteToolResultV1(result, projectTarget);
  } catch {
    served = undefined;
  }
  const whole = served === undefined ? undefined : await sent(served);
  if (whole !== undefined) return whole;
  for (const reduced of reducedMutations(
    served ?? (result as unknown as Readonly<Record<string, unknown>>),
  )) {
    const framed = await sent(reduced);
    if (framed !== undefined) return framed;
  }
  throw Object.assign(new Error("A recovered write result does not conform to its output schema"), {
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    repair: { id: "report-system-fault", params: { reason: "mutation-result-schema" } },
  });
}
/** One `bash` run as the tool returns it (design `agent-source-shell` §3.2). */
interface BashRowV1 {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  /** stdout or stderr was cut to fit the result bound. */
  readonly truncated: boolean;
  /** The submitted write set's `source_edit` result. */
  readonly edit?: Readonly<Record<string, unknown>>;
  /** `/project` paths the script changed that were not applied. */
  readonly discardedPaths?: readonly string[];
}
type BashEnvelopeV1 = Readonly<Record<string, unknown>> & {
  readonly outcome: "ran";
  readonly rows: readonly [BashRowV1];
};
const isBashEnvelope = (value: Readonly<Record<string, unknown>>): value is BashEnvelopeV1 =>
  value.outcome === "ran";
/** A prefix of `text` with at most `units` UTF-16 units, never ending inside a surrogate pair. */
function head(text: string, units: number): string {
  if (units >= text.length) return text;
  const unit = text.charCodeAt(units - 1);
  const cut = units > 0 && unit >= 0xd800 && unit <= 0xdbff ? units - 1 : units;
  return text.slice(0, cut);
}
/** A suffix of `text` with at most `units` UTF-16 units, never starting inside a surrogate pair. */
function tail(text: string, units: number): string {
  if (units >= text.length) return text;
  const start = text.length - units;
  const unit = text.charCodeAt(start);
  return text.slice(units > 0 && unit >= 0xdc00 && unit <= 0xdfff ? start + 1 : start);
}
/**
 * A script's output cut to fit `frame`'s result: stdout keeps its start and stderr its end, both
 * cut to the longest equal length that fits. Undefined when the result does not fit without output.
 */
function fittedOutput(
  output: { readonly stdout: string; readonly stderr: string },
  frame: (stdout: string, stderr: string) => unknown,
): JsonDomainMcpResultV1 | undefined {
  const fits = (units: number) => {
    try {
      return jsonDomainMcpResultV1(frame(head(output.stdout, units), tail(output.stderr, units)));
    } catch (error) {
      if (error instanceof AuthoringResultBoundError) return undefined;
      throw error;
    }
  };
  let best = fits(0);
  if (best === undefined) return undefined;
  // Shorter output never takes more bytes, so the longest length that fits is found by halving.
  for (let low = 1, high = Math.max(output.stdout.length, output.stderr.length); low <= high;) {
    const middle = Math.floor((low + high) / 2);
    const fitted = fits(middle);
    if (fitted === undefined) high = middle - 1;
    else {
      best = fitted;
      low = middle + 1;
    }
  }
  return best;
}
/**
 * A `bash` result in the result bound. The edit is fitted first with the mutation fitting, output
 * cut to nothing, so a saved edit is never reported as an oversized read; an edit whose material
 * fields do not fit is sent as its envelope (`reducedMutations`), as `servedWrite` sends a write.
 * Then the output is cut as `fittedOutput` cuts it, and `truncated` is set when stdout or stderr
 * was cut.
 */
function bashResult(value: BashEnvelopeV1): JsonDomainMcpResultV1 {
  try {
    return jsonDomainMcpResultV1(value);
  } catch (error) {
    if (!(error instanceof AuthoringResultBoundError)) throw error;
  }
  const row = value.rows[0];
  // truncated reports a cut of stdout or stderr, not a fitted edit.
  const framed = (
    edit: Readonly<Record<string, unknown>> | undefined,
    stdout: string,
    stderr: string,
  ) => ({
    ...value,
    rows: [
      {
        ...row,
        stdout,
        stderr,
        truncated:
          row.truncated || stdout.length < row.stdout.length || stderr.length < row.stderr.length,
        ...(edit === undefined ? {} : { edit }),
      },
    ],
  });
  let edit = row.edit;
  if (edit !== undefined && isMutationValue(edit)) {
    const fitted = fittedMutation(edit, (mutation) => framed(mutation, "", ""));
    // The host already settled the edit: a refusal here would have the agent redo a saved edit.
    edit =
      fitted === undefined
        ? reducedMutations(edit)[1]!
        : (fitted.structuredContent.rows as readonly BashRowV1[])[0]!.edit;
  }
  const best = fittedOutput(row, (stdout, stderr) => framed(edit, stdout, stderr));
  if (best === undefined) {
    throw Object.assign(new Error("A bash result without output exceeds the result bound"), {
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "bash-result-bytes" } },
    });
  }
  return best;
}
/**
 * A write tool's domain result framed again as its tool frames it, through the same fit: a `bash`
 * run's (`bashResult`), or a mutation's or a recovery's (`wrapper`). A conversation's surface
 * frames a saved result again once it carries `rendered`.
 */
export function framedSourceTargetWriteResultV1(
  value: Readonly<Record<string, unknown>>,
): JsonDomainMcpResultV1 {
  return isBashEnvelope(value) ? bashResult(value) : wrapper(value);
}
/**
 * A `bash` preview result in the result bound: output cut as `fittedOutput` cuts it, `truncated`
 * set. A result that does not fit without output refuses as any oversized preview (KST_SOURCE_TARGET_READ_TOO_LARGE).
 */
function bashPreviewResult(
  value: Readonly<Record<string, unknown>> & { readonly stdout: string; readonly stderr: string },
): JsonDomainMcpResultV1 {
  try {
    return jsonDomainMcpResultV1(value);
  } catch (error) {
    if (!(error instanceof AuthoringResultBoundError)) throw error;
  }
  return (
    fittedOutput(value, (stdout, stderr) => ({ ...value, stdout, stderr, truncated: true })) ??
    wrapper(value)
  );
}
/**
 * The authenticated source facts of one target observation. A dirty draft or
 * an owner without current source facts throws the coded refusal every
 * fact observation of that target returns; `tool` names the caller.
 */
export function sourceTargetFactsV1(
  observed: SourceTargetToolObservationV1,
  tool: string,
): SourceFactsV1 {
  if (observed.draft.dirty)
    throw user(
      "Settle this conversation's working draft before reading source facts",
      "KST_WORKING_DRAFT_PENDING",
      "settle-working-draft",
      { tool, pendingCount: observed.files.length },
    );
  if (observed.semanticUnavailable !== undefined)
    throw Object.assign(
      new Error(observed.semanticUnavailable.message),
      observed.semanticUnavailable,
    );
  if (observed.semantic === undefined)
    throw new TypeError("Clean source has no authenticated source facts");
  return observed.semantic;
}
/**
 * The `application_read` tool result: one projection result in its observation envelope, with
 * authored site addresses served as handles. The host measures the result bound on exactly this value.
 * A `{node}` detail's own `diagnostics` (KST_ATTACHMENT_HOOKS_OFF for an attachments read with hooks off) replace the
 * envelope's empty list in place.
 */
export function applicationReadToolResultV1(
  envelope: {
    readonly target: SourceTargetV1;
    readonly basis: SourceTargetBasisV1;
    readonly draftBasis: SourceTargetBasisV1;
    readonly draft: SourceTargetDraftV1;
  },
  result: ApplicationReadResultV1,
): Readonly<Record<string, unknown>> {
  return servedAddressesV1({
    revision: 1,
    target: envelope.target,
    basis: envelope.basis,
    draftBasis: envelope.draftBasis,
    draft: envelope.draft,
    diagnostics: [],
    ...result,
  }) as Readonly<Record<string, unknown>>;
}
/**
 * A routed write's result, which keeps its one entry's catalog outcomes at the top, as the batch's result it
 * stands for: its one entry's outcome in `entries[0]`, the marker and moved fields gone. Live replies
 * and recovery both read it here. `skippedChecks` stays at the top: one assessment produces it.
 */
function routedWriteToolResult({
  routed: _routed,
  related,
  app,
  template,
  instance,
  assembly,
  parts,
  covered,
  dropped,
  removal,
  ...envelope
}: SourceTargetResultV1): Readonly<Record<string, unknown>> {
  const skippedChecks = template?.skippedChecks ?? envelope.skippedChecks;
  const outcome =
    envelope.status === "saved"
      ? "changed"
      : envelope.status === "drafted" ||
          envelope.status === "unchanged" ||
          envelope.status === "refused"
        ? envelope.status
        : undefined;
  return {
    ...envelope,
    // The notes say the theme was saved, so only a saved result carries them.
    ...(app === undefined || app.lowContrast.length === 0 || envelope.status !== "saved"
      ? {}
      : { diagnostics: [...envelope.diagnostics, ...app.lowContrast.map(lowContrastNoteV1)] }),
    ...(skippedChecks === undefined ? {} : { skippedChecks }),
    ...(outcome === undefined
      ? {}
      : {
          entries: [
            {
              index: 0,
              outcome,
              ...(template === undefined
                ? {}
                : {
                    instance: { id: template.instance },
                    name: template.name,
                    declared: template.declared,
                    covered: template.covered,
                    ...(template.link === undefined ? {} : { link: template.link }),
                    ...(template.unrendered === undefined ? {} : { unrendered: true }),
                  }),
              ...(instance === undefined ? {} : { instance: { id: instance } }),
              ...(assembly === undefined ? {} : { assembly }),
              ...(parts === undefined ? {} : { parts }),
              ...(covered === undefined ? {} : { covered }),
              ...(dropped === undefined ? {} : { dropped }),
              ...(removal === undefined ? {} : { removal }),
              ...(related === undefined ? {} : { related }),
              ...(app === undefined ? {} : { app: app.settings }),
            },
          ],
        }),
  };
}
/** KST_APP_THEME_LOW_CONTRAST for one pair an `app.update` left under 4.5:1. */
export function lowContrastNoteV1(row: AppLowContrastV1): GateDiagnostic {
  const field = row.mode === "light" ? "colors" : "darkColors";
  // `move` says which color (`AppLowContrastV1`): the surface nearer the page, or the text away from
  // its background.
  const pageText =
    row.background !== "background" && row.foreground !== `${row.background}-foreground`;
  const fix =
    row.move === "background"
      ? `setting ${row.background} near background in lightness, since catalog parts draw the page's ${row.foreground} on ${row.background}`
      : pageText
        ? `setting ${row.foreground} further from ${row.background} in lightness`
        : `setting ${row.foreground} further from ${row.background} in lightness, or ${row.background} when ${row.foreground} is already white or near-black`;
  return {
    code: "KST_APP_THEME_LOW_CONTRAST",
    fault: "user",
    message: `KST_APP_THEME_LOW_CONTRAST: in ${row.mode} mode, ${row.foreground} text on ${row.background} has a contrast of ${row.ratio}:1, under the 4.5:1 that text needs. The theme was saved. To fix it, send app.update with theme.${field} ${fix}`,
    repair: {
      id: "raise-theme-contrast",
      params: {
        mode: row.mode,
        background: row.background,
        foreground: row.foreground,
        ratio: row.ratio,
        move: row.move,
      },
    },
  };
}
/**
 * A routed refusal on a program for an id the program does not hold. `application_read` returns the
 * project's ids in a program chat, where an omitted write target is the program, so the id may be
 * the project's: the refusal says how to write there.
 */
function namingProjectTarget(result: SourceTargetResultV1): SourceTargetResultV1 {
  if (result.target.kind !== "program") return result;
  return {
    ...result,
    diagnostics: result.diagnostics.map((row) =>
      row.repair?.id === "reread-catalog-instances" &&
      (row.code === "KST_TEMPLATE_INSTANCE_NOT_FOUND" || row.code === "KST_ASSEMBLY_RECORD_MISSING")
        ? { ...row, message: `${row.message}. ${PROJECT_TARGET_HINT_V1}` }
        : row,
    ),
  };
}
/**
 * A mutation result as a tool serves it: an `application_write`'s `application` facts beside the
 * envelope (`entries`, with a move's address served as its handle, and `areaDiagnostics`); a routed
 * write's catalog outcomes in its one entry; any other result as it is.
 */
export function applicationWriteToolResultV1(
  result: SourceTargetResultV1,
  projectTarget: boolean,
): Readonly<Record<string, unknown>> {
  if (result.routed !== undefined)
    return routedWriteToolResult(projectTarget ? namingProjectTarget(result) : result);
  const { application, ...envelope } = result;
  return application === undefined
    ? envelope
    : {
        ...envelope,
        entries: servedAddressesV1(application.entries),
        ...(application.areaDiagnostics === undefined
          ? {}
          : { areaDiagnostics: application.areaDiagnostics }),
      };
}
/** A thrown error that carries its own registered code, even when it is also a TypeError. */
function isCodedError(error: unknown): boolean {
  const carrier = error as { code?: unknown; fault?: unknown } | null;
  return (
    error instanceof Error &&
    typeof carrier?.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(carrier.code) &&
    (carrier.fault === "user" || carrier.fault === "system")
  );
}
/**
 * The `note` of a drafted `apply_patch` or `source_edit` result: the edit is kept, unsaved, and the
 * next edit fixes it. A `discard_draft` after a first page's drafted write threw the whole build
 * away (10 of 77 drafted results in the live-brief runs of 2026-11-27).
 */
function draftedNote(tool: string): string {
  const fix = tool === "apply_patch" ? "Update File hunks" : "replacements";
  return `Not saved. The working draft keeps your files: fix what the diagnostics name with ${fix}, and the next write saves the whole draft. discard_draft deletes all of it.`;
}
/**
 * The paths an `apply_patch` or `source_edit` wrote, moved or deleted (kept, or refused with the
 * request), as the agent spelled them (an unnamed ephemeral create's under its minted root): the
 * agent wrote the text, so the result lists the paths and not the text. A patch that does not parse
 * has none. Then a saved result's own `paths` the request did not name: the rest of the draft it
 * saved.
 */
function writtenPaths(
  tool: string,
  request: Readonly<Record<string, unknown>>,
  result: SourceTargetResultV1,
): Pick<SourceTargetResultV1, "paths"> {
  if (!["saved", "drafted", "confirmation-required", "refused"].includes(result.status)) return {};
  let paths: readonly string[] = [];
  if (tool === "apply_patch" && typeof request.patch === "string") {
    const parsed = parsePatchEnvelopeV1(request.patch);
    if (parsed.ok) paths = parsed.value.paths;
  } else if (tool === "source_edit" && Array.isArray(request.files)) {
    paths = [
      ...new Set(
        request.files.flatMap((file: unknown) =>
          isRecord(file) && typeof file.path === "string" ? [file.path] : [],
        ),
      ),
    ].sort();
  }
  const root = result.rebasedRoot;
  const rebased = paths.map((path) =>
    root !== undefined && path.startsWith(root.from)
      ? root.to + path.slice(root.from.length)
      : path,
  );
  const all = [...new Set([...rebased, ...(result.paths ?? [])])];
  return all.length === 0 ? {} : { paths: all };
}
/**
 * The `source_read` line prefix `line` starts with, exactly as a read serves it (the number, then
 * a tab), or undefined.
 */
function readLinePrefix(line: string): string | undefined {
  const match = /^ *([1-9][0-9]*)\t/u.exec(line);
  return match !== null && match[0] === numberedLineV1(Number(match[1]), "") ? match[0] : undefined;
}
/** `text`'s lines with each one's `source_read` prefix removed. */
function withoutReadPrefixes(rows: readonly string[]): readonly string[] {
  return rows.map((row) => row.slice(readLinePrefix(row)?.length ?? 0));
}
/** The unmatched text of a KST_PATCH_HUNK_MATCH_FAILED hunk or KST_REPLACEMENT_MATCH_COUNT_MISMATCH replacement that matched nothing, or undefined. */
function unmatchedText(
  tool: string,
  request: Readonly<Record<string, unknown>>,
  row: GateDiagnostic,
):
  | {
      readonly path: string;
      readonly rows: readonly string[];
      readonly at: Readonly<Record<string, number>>;
    }
  | undefined {
  const params = row.repair?.params;
  if (!isRecord(params) || typeof params.path !== "string" || params.matches !== 0)
    return undefined;
  if (
    tool === "apply_patch" &&
    row.code === "KST_PATCH_HUNK_MATCH_FAILED" &&
    typeof params.hunk === "number" &&
    typeof request.patch === "string"
  ) {
    const parsed = parsePatchEnvelopeV1(request.patch);
    const hunk = parsed.ok
      ? parsed.value.sections
          .flatMap((section) => (section.operation === "replace" ? section.hunks : []))
          .find((item) => item.index === params.hunk)
      : undefined;
    if (hunk === undefined) return undefined;
    const old = hunk.lines.filter((line) => line.kind !== "add").map((line) => line.text);
    return {
      path: params.path,
      rows: old.length > 0 ? old : hunk.contexts,
      at: { hunk: params.hunk },
    };
  }
  if (
    tool === "source_edit" &&
    row.code === "KST_REPLACEMENT_MATCH_COUNT_MISMATCH" &&
    typeof params.replacement === "number" &&
    Array.isArray(request.files)
  ) {
    const file = request.files.find(
      (item: unknown) => isRecord(item) && item.kind === "replace" && item.path === params.path,
    ) as { readonly replacements?: unknown } | undefined;
    const replacement = Array.isArray(file?.replacements)
      ? (file.replacements[params.replacement] as { readonly oldText?: unknown } | undefined)
      : undefined;
    return typeof replacement?.oldText === "string"
      ? {
          path: params.path,
          rows: replacement.oldText.split("\n"),
          at: { replacement: params.replacement },
        }
      : undefined;
  }
  return undefined;
}
/**
 * KST_READ_LINE_PREFIX_IN_EDIT for a KST_PATCH_HUNK_MATCH_FAILED hunk or KST_REPLACEMENT_MATCH_COUNT_MISMATCH replacement that matched nothing, whose first line
 * starts with the exact `source_read` line prefix and which, without the prefixes, occurs in
 * `source` (the text it was matched against): the agent copied the numbers as source. Undefined
 * otherwise, so the original diagnostic stands. The prefix is reported, never stripped.
 */
function copiedReadPrefix(
  tool: string,
  unmatched: NonNullable<ReturnType<typeof unmatchedText>>,
  source: string | undefined,
): GateDiagnostic | undefined {
  const prefix = readLinePrefix(unmatched.rows[0] ?? "");
  if (prefix === undefined || source === undefined) return undefined;
  const stripped = withoutReadPrefixes(unmatched.rows);
  const found =
    tool === "apply_patch"
      ? (() => {
          const rows = nfPatchLinesV1(source).map((line) => line.trimEnd());
          const pattern = stripped.map((line) => line.trimEnd());
          for (let start = 0; start + pattern.length <= rows.length; start += 1)
            if (pattern.every((line, offset) => rows[start + offset] === line)) return true;
          return false;
        })()
      : source.replaceAll("\r\n", "\n").includes(stripped.join("\n"));
  if (!found) return undefined;
  const { path, at } = unmatched;
  return {
    code: "KST_READ_LINE_PREFIX_IN_EDIT",
    fault: "user",
    message: `${tool === "apply_patch" ? "Patch hunk" : "oldText"} for ${path} starts with the source_read line prefix ${JSON.stringify(prefix)}, which is not source; send the lines without it`,
    file: path,
    repair: { id: "strip-read-line-prefix", params: { path, prefix, ...at } },
  };
}
/** A refused edit's diagnostics with each copied read prefix served as KST_READ_LINE_PREFIX_IN_EDIT. */
async function servedEditDiagnostics(
  tool: string,
  request: Readonly<Record<string, unknown>>,
  result: SourceTargetResultV1,
  draft: () => Promise<readonly TargetSourceFileV1[]>,
): Promise<readonly GateDiagnostic[]> {
  const unmatched = result.diagnostics.map((row) => unmatchedText(tool, request, row));
  // Only a refusal whose text looks copied from a read observes the draft it was matched against.
  if (
    !unmatched.some((row) => row !== undefined && readLinePrefix(row.rows[0] ?? "") !== undefined)
  )
    return result.diagnostics;
  const files = await draft();
  return result.diagnostics.map((row, index) => {
    const text = unmatched[index];
    if (text === undefined) return row;
    const source = files.find((file) => file.path === text.path)?.source;
    return copiedReadPrefix(tool, text, source) ?? row;
  });
}
function lines(source: string): readonly string[] {
  const rows = source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/gu) ?? [];
  if (rows.at(-1) === "") rows.pop();
  return rows;
}
/**
 * An unnamed durable create is its named form: its Program ID is its source's root slug.
 * Every other request, an ephemeral create and a mount-named create included,
 * keeps its target.
 */
function namedDurableCreate(
  target: SourceTargetRequestV1,
  adapter: SourceMutationAdapterV1 | undefined,
  args: Record<string, unknown>,
): SourceTargetRequestV1 {
  const basis = args.basis as
    | { readonly intent?: unknown; readonly persistence?: unknown }
    | null
    | undefined;
  if (
    adapter === undefined ||
    target.kind !== "program" ||
    target.programId !== undefined ||
    target.name !== undefined ||
    basis === null ||
    typeof basis !== "object" ||
    basis.intent !== "create" ||
    basis.persistence === "ephemeral"
  )
    return target;
  const { target: _target, basis: _basis, ...grammar } = args;
  const parsed = adapter.parseRequest(adapter.ownRequest(grammar));
  if (!parsed.ok)
    throw Object.assign(new Error(parsed.failure.diagnostic.message), parsed.failure.diagnostic);
  return Object.freeze({
    kind: "program",
    programId: unnamedCreateRootSlugV1(parsed.paths),
  });
}
/**
 * A program conversation's targets: an absent `target` names
 * `defaultTarget`, and `admit` throws a coded refusal for a target the conversation may not use.
 * An unnamed ephemeral create reaches `admit` without its Program ID. `projectTarget`: `admit`
 * takes the project, so a refusal on a program can point at it.
 */
export interface SourceTargetScopeV1 {
  readonly defaultTarget: SourceTargetV1;
  readonly projectTarget: boolean;
  admit(
    target: SourceTargetRequestV1,
    context: ToolInvocationContextV1,
    tool: string,
  ): Promise<void>;
}
/** The protocols the source-target surface serves: the two source grammars and `bash`. */
export type SourceTargetProtocolV1 = "bash" | "patch" | "source-edit";
/** Pure advertised grammar; no source owner or executable authority is created. */
export function sourceTargetToolSpecsV1(
  input: {
    readonly protocols?: readonly SourceTargetProtocolV1[];
    /** `execution.attachmentHooks` is on: offers set_program_attachment. Absent: offered. */
    readonly attachmentHooks?: boolean;
    /** Adds the resolve_target helper (classifier helpers enabled). */
    readonly resolveTarget?: boolean;
  } = {},
): readonly AdvertisedToolSpecV1[] {
  const protocols = new Set(input.protocols ?? ["patch", "source-edit"]);
  const bases: AdvertisedToolSpecV1[] = [
    ...SOURCE_OBSERVATION_TOOL_SPECS_V3,
    APPLICATION_READ_TOOL_SPEC,
    APPLICATION_WRITE_TOOL_SPEC,
    ...(input.resolveTarget === true ? [RESOLVE_TARGET_TOOL_SPEC_V1] : []),
    ...(protocols.has("patch") ? [PATCH_TOOL_SPEC_V1] : []),
    ...(protocols.has("source-edit") ? SOURCE_EDIT_TOOL_SPECS_V1 : []),
    ...(protocols.has("bash") ? [BASH_TOOL_SPEC_V1] : []),
    {
      name: "accept_draft",
      description: toolDescription("accept_draft"),
      inputSchema: closed(
        {
          confirmation: CONFIRMATION_SCHEMA,
          metadata: CATALOG_METADATA_SCHEMA,
          ...RENAME_SCHEMAS,
          renames: RENAME_ANSWERS_SCHEMA,
        },
        [],
      ),
    },
    {
      name: "discard_draft",
      description: toolDescription("discard_draft"),
      inputSchema: closed({}),
    },
    {
      name: "set_program_profile",
      description: toolDescription("set_program_profile"),
      inputSchema: closed({ programProfile: { enum: ["strict", "relaxed", null] } }),
    },
    ...(input.attachmentHooks !== false
      ? [
          {
            name: "set_program_attachment",
            description: toolDescription("set_program_attachment"),
            inputSchema: closed(
              { attachment: ATTACHMENT_DECLARATION_SCHEMA, base: HANDLE_BASE_SCHEMA_V1 },
              ["attachment"],
            ),
          },
        ]
      : []),
    {
      name: "recover_write",
      description: toolDescription("recover_write"),
      inputSchema: closed({}),
    },
    {
      name: "template_search",
      description: toolDescription("template_search"),
      inputSchema: closed({}),
    },
    {
      name: "template_read",
      description: toolDescription("template_read"),
      inputSchema: SHARED_SHAPE_INPUT_SCHEMAS.template_read,
    },
    {
      name: "template_instance_list",
      description: toolDescription("template_instance_list"),
      inputSchema: closed({}),
    },
    {
      name: "template_instance_read",
      description: toolDescription("template_instance_read"),
      inputSchema: closed({ id: INSTANCE_ID_SCHEMA }),
    },
    {
      name: "assembly_list",
      description: toolDescription("assembly_list"),
      inputSchema: closed({}),
    },
    {
      name: "assembly_read",
      description: toolDescription("assembly_read"),
      inputSchema: closed({ id: ASSEMBLY_ID_SCHEMA }),
    },
  ];
  const specs = bases.map((spec) => {
    const schema = spec.inputSchema as {
      properties?: object;
      required?: readonly string[];
      description?: string;
      $defs?: object;
    };
    const mutation = isMutation(spec.name);
    // First, so a dry run ends an early preview before any source streams (the preview decoder).
    const dryRun = SOURCE_DRY_RUN_TOOLS_V1.has(spec.name)
      ? {
          dryRun: {
            type: "boolean",
            description:
              spec.name === BASH_TOOL_NAME_V1
                ? fieldText("bash-dry-run")
                : spec.name === APPLICATION_WRITE_TOOL_NAME_V1
                  ? fieldText("application-dry-run")
                  : fieldText("patch-dry-run"),
          },
        }
      : {};
    const properties =
      spec.name === "source_edit"
        ? {
            ...dryRun,
            target: SOURCE_TARGET_REQUEST_SCHEMA_V1,
            basis: SOURCE_TARGET_PROGRAM_CREATE_BASIS_SCHEMA_V1,
            ...schema.properties,
          }
        : {
            ...dryRun,
            ...schema.properties,
            ...(mutation
              ? { target: SOURCE_TARGET_REQUEST_SCHEMA_V1 }
              : { target: SOURCE_TARGET_SCHEMA_V1 }),
            // Only a source mutation can create a program.
            ...(spec.name === "apply_patch"
              ? { basis: SOURCE_TARGET_PROGRAM_CREATE_BASIS_SCHEMA_V1, ...RENAME_SCHEMAS }
              : {}),
          };
    return Object.freeze({
      name: spec.name,
      description: spec.description,
      outputSchema: SOURCE_TARGET_RESULT_SCHEMAS_V1[spec.name]!,
      inputSchema: {
        ...closed(properties, [...(schema.required ?? [])]),
        ...(schema.description === undefined ? {} : { description: schema.description }),
        ...(schema.$defs === undefined ? {} : { $defs: schema.$defs }),
      },
    });
  });
  return Object.freeze(specs);
}

/** Same source syntax with optional target/basis; a scope changes the default target and admits targets. */
export function createSourceTargetToolSurfaceV1(input: {
  readonly host: SourceTargetToolHostV1;
  readonly protocols?: readonly SourceTargetProtocolV1[];
  /**
   * `bash`'s `/guidance` mount: the composition's guidance serving, unless the call's context
   * carries its conversation's (`ToolInvocationContextV1.guidance`). Absent: no `/guidance`.
   */
  readonly guidance?: AgentBashGuidanceV1;
  /**
   * `bash`'s `curl`: the project's `agent.network` enforcement, and a host fetch that replaces
   * just-bash's network layer and enforces that mode itself (the browser runtime). Absent: network off.
   */
  readonly bashNetwork?: { readonly network: AgentBashNetworkV1; readonly fetch?: SecureFetch };
  /** As `sourceTargetToolSpecsV1`. */
  readonly attachmentHooks?: boolean;
  /** Present only when classifier helpers are enabled; it adds resolve_target. */
  readonly resolveTarget?: SourceTargetResolveTargetPortV1;
  /** A program conversation's default target and target admission. */
  readonly scope?: SourceTargetScopeV1;
}): ToolSurface {
  const specs = sourceTargetToolSpecsV1({
    protocols: input.protocols,
    resolveTarget: input.resolveTarget !== undefined,
    ...(input.attachmentHooks === undefined ? {} : { attachmentHooks: input.attachmentHooks }),
  });
  const tools: Record<
    string,
    (
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ) => Promise<unknown>
  > = {};
  /**
   * `bash` runs by invocation id, oldest first, at most `BASH_LIMITS_V1.rememberedRuns`, for this
   * surface's lifetime: a re-delivered id gets its first run's result and a changed request under
   * it refuses. An id this surface does not remember is looked up through `host.recover`.
   */
  const bashRuns = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly value: Promise<Readonly<Record<string, unknown>>>;
      /** The submitted write set's paths, once the run submits. */
      submitted?: readonly string[];
    }
  >();
  /**
   * A `bash` row's `edit`, with the submitted write set as `paths` when this surface saw it
   * submitted. The host already settled it, so when serving it throws (as `servedWrite` handles), it
   * is served as its material fields: a throw here would reach the model as a refusal.
   */
  const servedEdit = (
    edit: SourceTargetResultV1,
    submitted?: readonly string[],
  ): Readonly<Record<string, unknown>> => {
    try {
      return {
        ...edit,
        ...(submitted === undefined || submitted.length === 0 ? {} : { paths: submitted }),
        diagnostics: edit.diagnostics.map(serveRegisteredDiagnosticV1),
      };
    } catch {
      return reducedMutations(edit as unknown as Readonly<Record<string, unknown>>)[0]!;
    }
  };
  const bashEnvelope = (target: SourceTargetV1, observed: SourceTargetToolObservationV1) => ({
    revision: 1,
    target,
    basis: observed.basis,
    draftBasis: observed.draftBasis,
    draft: observed.draft,
    ...(observed.execution === undefined ? {} : { execution: observed.execution }),
    diagnostics: [] as readonly GateDiagnostic[],
    outcome: "ran" as const,
  });
  /**
   * An invocation whose output this surface does not hold: its recorded edit, without output. The
   * edit carries the write set's paths, and a refused one lists them as discarded, when this
   * surface saw them submitted; the record does not keep them.
   */
  const storedBash = async (
    target: SourceTargetV1,
    key: string,
    view: "draft" | "accepted",
    stored: SourceTargetResultV1,
    submitted?: readonly string[],
  ) => ({
    ...bashEnvelope(target, await input.host.observe(target, key, view)),
    rows: [
      {
        stdout: "",
        stderr: "bash: this invocation already ran; its output was not retained\n",
        exitCode: 0,
        truncated: false,
        edit: servedEdit(stored, submitted),
        ...(stored.status === "refused" && submitted !== undefined
          ? { discardedPaths: submitted }
          : {}),
      },
    ] as const,
  });
  /** A remembered result, its edit as the target now records it (a retained save settles); a run that threw answers from the record. */
  const rememberedBash = async (
    target: SourceTargetV1,
    key: string,
    view: "draft" | "accepted",
    invocationId: ToolInvocationContextV1["invocationId"],
    remembered: {
      readonly value: Promise<Readonly<Record<string, unknown>>>;
      readonly submitted?: readonly string[];
    },
  ): Promise<JsonDomainMcpResultV1> => {
    let value: Readonly<Record<string, unknown>>;
    try {
      value = await remembered.value;
    } catch (error) {
      const stored = await input.host.recover(target, invocationId);
      if (stored === null) throw error;
      return bashResult(await storedBash(target, key, view, stored, remembered.submitted));
    }
    if (!isBashEnvelope(value)) return wrapper(value);
    const row = value.rows[0];
    if (row.edit === undefined) return bashResult(value);
    const recovered = await input.host.recover(target, invocationId);
    return bashResult({
      ...value,
      rows: [
        {
          ...row,
          ...(recovered === null ? {} : { edit: servedEdit(recovered, remembered.submitted) }),
        },
      ],
    });
  };
  /** `script` as `bash` takes it, with or without `dryRun`. */
  const ownScript = (script: unknown): string => {
    const shape = (message: string) =>
      user(message, undefined, undefined, {
        component: BASH_TOOL_NAME_V1,
        reason: "request-shape",
        field: "script",
      });
    if (typeof script !== "string" || script.length === 0)
      throw shape("bash.script must be a non-empty string");
    if (UTF8.encode(script).byteLength > BASH_LIMITS_V1.scriptUtf8Bytes)
      throw shape(`bash.script exceeds ${BASH_LIMITS_V1.scriptUtf8Bytes} UTF-8 bytes`);
    // A `\b` meant for sed arrives as U+0008: refused before it runs or writes a file.
    const found = sourceControlCharacterV1(script);
    if (found !== undefined) throw shape(sourceControlCharacterMessageV1("bash.script", found));
    return script;
  };
  /** `/app/application.json` for a script over `observed`: the project's graph at the observation's basis. */
  const bashGraph = (
    target: SourceTargetV1,
    key: string,
    observed: SourceTargetToolObservationV1,
  ): AgentBashGraphProviderV1 | undefined => {
    const graph = input.host.applicationGraph;
    // The graph serves only the project; a conversation whose policy withholds application_read is not admitted to the project target.
    if (target.kind !== "project" || graph === undefined) return undefined;
    return async () => {
      const read = await graph(target, { attachmentKey: key });
      if (read.kind === "refused") {
        const [first, ...rest] = read.diagnostics;
        if (first === undefined)
          throw Object.assign(
            new Error("The application graph read refused without a diagnostic"),
            {
              code: "KST_INTERNAL_FAULT",
              fault: "system",
              repair: { id: "report-system-fault", params: { reason: "application-projection" } },
            },
          );
        return { kind: "refused", diagnostics: [first, ...rest] };
      }
      if (canonical(read.basis) !== canonical(observed.basis))
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_SOURCE_TARGET_STALE",
              message:
                "The application graph is at another basis than this script's observation: a save landed during the call",
            },
          ],
        };
      return { kind: "read", graph: read.graph };
    };
  };
  /** A host without pure assessment refuses every `dryRun`. */
  const previewUnavailable = (): Error =>
    Object.assign(new Error("Pure source assessment is unavailable"), {
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { reason: "source-preview-unavailable" },
      },
    });
  const assertPreviewAvailable = (): void => {
    if (input.host.preview === undefined) throw previewUnavailable();
  };
  /** One complete source proposal assessed against the working draft; nothing changes. */
  const previewSource = async (
    target: SourceTargetV1,
    key: string,
    basis: SourceTargetBasisV1 | undefined,
    adapter: SourceMutationAdapterV1,
    grammar: Record<string, unknown>,
  ): Promise<JsonDomainMcpResultV1> => {
    const result = await input.host.preview!(target, {
      attachmentKey: key,
      ...(basis === undefined ? {} : { basis }),
      adapter,
      request: adapter.ownRequest(grammar),
    });
    return wrapper({
      ...result,
      ...(Array.isArray(result.diagnostics)
        ? {
            diagnostics: result.diagnostics.map((item) =>
              serveRegisteredDiagnosticV1(item as GateDiagnostic),
            ),
          }
        : {}),
    });
  };
  /**
   * `bash` with `dryRun`: the script runs over the working draft with the network off, and an
   * exit-0 write set is assessed through the host's preview, the preparation `source_edit` previews
   * use, with `expectedDraft` from the script's observation. Nothing is saved.
   */
  const previewBash = async (
    target: SourceTargetV1,
    grammar: Record<string, unknown>,
    key: string,
    guidance: AgentBashGuidanceV1 | undefined,
    attachments: AgentBashAttachmentsV1 | undefined,
    signal: AbortSignal | undefined,
  ): Promise<JsonDomainMcpResultV1> => {
    const { script: given, ...extra } = grammar;
    const unknown = Object.keys(extra)[0];
    if (unknown !== undefined)
      throw user(`bash with dryRun takes script and target, not ${unknown}`, undefined, undefined, {
        component: BASH_TOOL_NAME_V1,
        reason: "request-shape",
        field: unknown,
      });
    const script = ownScript(given);
    const observed = await input.host.observe(target, key, "draft");
    const applicationGraph = bashGraph(target, key, observed);
    const run = await runAgentBashV1({
      script,
      files: observed.files,
      acceptedFiles: observed.acceptedFiles,
      writable: true,
      allowsWrite: observed.allowsWrite ?? (() => false),
      ...(applicationGraph === undefined ? {} : { applicationGraph }),
      ...(guidance === undefined ? {} : { guidance }),
      ...(attachments === undefined ? {} : { attachments }),
      network: { mode: "off" },
      ...(signal === undefined ? {} : { signal }),
    });
    if (run.outcome === "cancelled") signal!.throwIfAborted();
    const output = {
      stdout: run.stdout,
      stderr: run.stderr,
      exitCode: run.exitCode,
      truncated: false,
    };
    const envelope = {
      revision: 1,
      target,
      basis: observed.basis,
      draft: observed.draft,
      diagnostics: [] as readonly GateDiagnostic[],
    };
    if (run.outcome === "unchanged")
      return bashPreviewResult({ ...envelope, outcome: "unchanged", ...output });
    if (run.outcome === "failed")
      return bashPreviewResult({
        ...envelope,
        outcome: "ran",
        ...output,
        discardedPaths: run.discardedPaths,
      });
    if (run.outcome === "refused")
      return bashPreviewResult({
        ...envelope,
        outcome: "refused",
        diagnostics: [serveRegisteredDiagnosticV1(run.diagnostic)],
        ...output,
        discardedPaths: run.discardedPaths,
      });
    if (run.outcome !== "submit") throw new TypeError("A bash run returned an unknown outcome");
    // As for `bash` itself, only a script that submits meets the write's admission.
    await input.host.admitDryRun?.(target);
    const result = await input.host.preview!(target, {
      attachmentKey: key,
      expectedDraft: observed.draft,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: run.request,
    });
    return bashPreviewResult({
      ...result,
      ...(Array.isArray(result.diagnostics)
        ? {
            diagnostics: result.diagnostics.map((item) =>
              serveRegisteredDiagnosticV1(item as GateDiagnostic),
            ),
          }
        : {}),
      ...output,
    });
  };
  const runBash = async (
    target: SourceTargetV1,
    request: Record<string, unknown>,
    trusted: ToolInvocationContextV1,
    key: string,
    guidance: AgentBashGuidanceV1 | undefined,
    attachments: AgentBashAttachmentsV1 | undefined,
    signal: AbortSignal | undefined,
  ): Promise<JsonDomainMcpResultV1> => {
    const { script: given, view = "draft", ...extra } = request;
    const shape = (message: string, field: string) =>
      user(message, undefined, undefined, {
        component: BASH_TOOL_NAME_V1,
        reason: "request-shape",
        field,
      });
    const unknown = Object.keys(extra)[0];
    if (unknown !== undefined)
      throw shape(`bash takes script, view and target, not ${unknown}`, unknown);
    const script = ownScript(given);
    if (view !== "draft" && view !== "accepted")
      throw shape('bash.view must be "draft" or "accepted"', "view");
    const invocationId = trusted.invocationId;
    const fingerprint = hashCanonicalId("b3:", UTF8.encode(canonical({ target, view, script })));
    const remembered = bashRuns.get(invocationId);
    if (remembered !== undefined) {
      if (remembered.fingerprint !== fingerprint)
        throw user(
          "This invocation already ran a different bash request; a script runs at most once per invocation",
          undefined,
          undefined,
          { component: BASH_TOOL_NAME_V1, reason: "request-shape" },
        );
      return rememberedBash(target, key, view, invocationId, remembered);
    }
    let settle!: (value: Readonly<Record<string, unknown>>) => void;
    let fail!: (error: unknown) => void;
    const value = new Promise<Readonly<Record<string, unknown>>>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    // A concurrent delivery of the same id waits for this run; a failed lookup or observation forgets it.
    value.catch(() => undefined);
    const entry: {
      readonly fingerprint: string;
      readonly value: typeof value;
      submitted?: readonly string[];
    } = { fingerprint, value };
    bashRuns.set(invocationId, entry);
    if (bashRuns.size > BASH_LIMITS_V1.rememberedRuns)
      bashRuns.delete(bashRuns.keys().next().value!);
    let ran = false;
    try {
      // A record of this invocation means its script already ran before this surface (a restart): never run it again.
      // The record binds this request's fingerprint; one bound to another script refuses as a changed retry.
      const stored = await input.host.recover(target, invocationId, fingerprint);
      if (stored !== null) {
        const result = await storedBash(target, key, view, stored);
        settle(result);
        return bashResult(result);
      }
      const observed = await input.host.observe(target, key, view);
      const envelope = bashEnvelope(target, observed);
      const applicationGraph = bashGraph(target, key, observed);
      ran = true;
      const run = await runAgentBashV1({
        script,
        files: observed.files,
        acceptedFiles: observed.acceptedFiles,
        writable: view === "draft",
        allowsWrite: observed.allowsWrite ?? (() => false),
        ...(applicationGraph === undefined ? {} : { applicationGraph }),
        ...(guidance === undefined ? {} : { guidance }),
        ...(attachments === undefined ? {} : { attachments }),
        network: input.bashNetwork?.network ?? { mode: "off" },
        ...(input.bashNetwork?.fetch === undefined ? {} : { fetch: input.bashNetwork.fetch }),
        ...(signal === undefined ? {} : { signal }),
      });
      const output = {
        stdout: run.stdout,
        stderr: run.stderr,
        exitCode: run.exitCode,
        truncated: false,
      };
      let result: Readonly<Record<string, unknown>>;
      if (run.outcome === "refused") {
        result = {
          revision: 1,
          outcome: "refused",
          diagnostics: [serveRegisteredDiagnosticV1(run.diagnostic)],
        };
      } else if (run.outcome === "submit") {
        entry.submitted = run.request.files.map((file) => file.path);
        const edit = await input.host.mutate(target, {
          context: trusted,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: run.request,
          expectedDraft: observed.draft,
          binding: fingerprint,
        });
        result = {
          ...envelope,
          rows: [
            {
              ...output,
              edit: servedEdit(edit, entry.submitted),
              ...(edit.status === "refused" ? { discardedPaths: entry.submitted } : {}),
            },
          ],
        };
      } else {
        result = {
          ...envelope,
          rows: [
            {
              ...output,
              ...(run.outcome === "unchanged" ? {} : { discardedPaths: run.discardedPaths }),
            },
          ],
        };
      }
      settle(result);
      // Cancellation is the call's own outcome; a re-delivered id gets the run's output and discarded paths.
      if (run.outcome === "cancelled") signal!.throwIfAborted();
      return isBashEnvelope(result) ? bashResult(result) : wrapper(result);
    } catch (error) {
      // Before the script ran nothing happened, so a retry may run it; after, its result is the one above or none.
      // An interpreter that did not load ran nothing either.
      if (
        (!ran || error instanceof AgentBashUnavailableError) &&
        bashRuns.get(invocationId) === entry
      )
        bashRuns.delete(invocationId);
      fail(error);
      throw error;
    }
  };
  for (const spec of specs)
    tools[spec.name] = async (received, context, signal) => {
      try {
        // `dryRun` selects the path and is no part of the request, so no write fingerprint sees it.
        const { dryRun: suppliedDryRun, ...withoutDryRun } = received;
        const takesDryRun = SOURCE_DRY_RUN_TOOLS_V1.has(spec.name);
        const args = takesDryRun ? withoutDryRun : received;
        const dryRun = isSourceDryRunV1(spec.name, received);
        // The host does not validate input schemas: anything but a boolean must not fall through to a write.
        if (takesDryRun && suppliedDryRun !== undefined && typeof suppliedDryRun !== "boolean")
          throw user(`${spec.name}.dryRun must be a boolean`, undefined, undefined, {
            component: spec.name,
            reason: "request-shape",
            field: "dryRun",
          });
        const trusted = ownWorkingDraftInvocationContextV1(context);
        const key = trusted.attachment?.key;
        if (key === undefined)
          throw new MissingAttachmentKeyError(trusted.attachment?.client ?? "other");
        // A conversation outside a program scope may use any target.
        const projectTarget = input.scope?.projectTarget ?? true;
        // application_read serves only the project, so it is its default in every scope.
        const requested = namedDurableCreate(
          ownSourceTargetRequestV1(
            Object.hasOwn(args, "target")
              ? args.target
              : spec.name === APPLICATION_READ_TOOL_NAME_V1
                ? { kind: "project" }
                : (input.scope?.defaultTarget ?? { kind: "project" }),
          ),
          // A dry run creates nothing, so an unnamed create stays unnamed and refuses below.
          dryRun ? undefined : MUTATIONS[spec.name],
          args,
        );
        await input.scope?.admit(requested, trusted, spec.name);
        const mutation = isMutation(spec.name);
        const { target: _target, basis: _basis, ...given } = args;
        // Declared renames are the save's, not the grammar's: they leave the request before it is owned.
        const { fieldRenames, entityRenames, renames: answering, ...declaring } = given;
        const accepting = spec.name === "accept_draft";
        const request = RENAMING_TOOLS.has(spec.name)
          ? accepting
            ? declaring
            : { ...declaring, ...(answering === undefined ? {} : { renames: answering }) }
          : given;
        const renames = RENAMING_TOOLS.has(spec.name)
          ? declaredRenames(fieldRenames, entityRenames)
          : undefined;
        let renameAnswers: Readonly<Record<string, HistoryShapeRenameAnswerV1>> | undefined;
        if (accepting && answering !== undefined) {
          try {
            renameAnswers = parseHistoryShapeRenameAnswersV1(answering);
          } catch (error) {
            throw shapeRenameRefusal(
              "malformed",
              `renames: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        if (!mutation && Object.hasOwn(args, "basis"))
          throw user("Observation requests do not supply a mutation basis");
        if (mutation) {
          if (
            requested.kind === "project" &&
            args.basis !== null &&
            typeof args.basis === "object" &&
            (args.basis as { kind?: unknown }).kind === "program"
          ) {
            const expected =
              (args.basis as { intent?: unknown }).intent === "create"
                ? 'target:{kind:"program"}'
                : 'target:{kind:"program",programId:"<programId>"}';
            throw user(
              `The selected target is the project, but basis belongs to a program. Supply ${expected} alongside basis; ` +
                "basis does not select the target. Omit metadata on a program edit.",
              undefined,
              undefined,
              { component: spec.name, reason: "request-shape", field: "target", expected },
            );
          }
          // A dry run creates nothing, so a create basis does not name its target.
          if (dryRun && requested.kind === "program" && requested.programId === undefined)
            throw user(
              `${spec.name} with dryRun needs a named target; a dry run creates nothing, so create the program first, ` +
                "then dry-run edits on the target its result names. Nothing changed.",
              undefined,
              undefined,
              { component: spec.name, reason: "request-shape" },
            );
          const basis = Object.hasOwn(args, "basis")
            ? ownCallerSourceTargetBasisV1(args.basis, requested)
            : undefined;
          if (
            requested.kind === "program" &&
            requested.programId === undefined &&
            basis === undefined
          )
            throw user(UNNAMED_MUTATION);
          if (dryRun && spec.name !== APPLICATION_WRITE_TOOL_NAME_V1) {
            assertPreviewAvailable();
            // Renames answer a save's confirmation, which a dry run never reaches.
            const saving = ["fieldRenames", "entityRenames", "renames"].find((field) =>
              Object.hasOwn(args, field),
            );
            if (saving !== undefined)
              throw user(`${spec.name} with dryRun takes no ${saving}`, undefined, undefined, {
                component: spec.name,
                reason: "request-shape",
                field: saving,
              });
            await input.host.admitDryRun?.(requested as SourceTargetV1);
            return await previewSource(
              requested as SourceTargetV1,
              key,
              basis,
              MUTATIONS[spec.name]!,
              request,
            );
          }
          if (spec.name === APPLICATION_WRITE_TOOL_NAME_V1) {
            const { confirmation, metadata, ...sent } = request;
            // A {ref: n} naming its own entry where only one earlier collection fits is that collection.
            const { value: write, rows: rewritten } = applicationSelfReferencesNamedV1(sent);
            const rewrites = rewritten.length === 0 ? {} : { rewrites: rewritten };
            let owned: ReturnType<typeof ownApplicationWriteRequestV1>;
            try {
              owned = ownApplicationWriteRequestV1(write, { routable: true });
              // Only a request the coordinator routes runs on a program: its batch path admits updates and node operations for host callers.
              if (requested.kind === "program") {
                const refusal = applicationProgramRefusalV1(owned, projectTarget);
                if (refusal !== undefined) {
                  if (dryRun)
                    refusal.message += `. Nothing changed. ${APPLICATION_PROGRAM_DRY_RUN_HINT_V1}`;
                  throw refusal;
                }
              }
            } catch (error) {
              // A refusal of the rewritten request carries its rewrites, saying nothing was saved.
              if (error instanceof Error && rewritten.length > 0)
                refusalNotices.set(error, applicationWriteRewrittenNoticesV1(rewritten, "refused"));
              throw error;
            }
            const ownedMetadata =
              metadata === undefined ? undefined : parseRevisionMetadataInputV1(metadata);
            const relayed =
              confirmation === undefined ? undefined : relayedConfirmation(confirmation, spec.name);
            if (dryRun) {
              if (input.host.dryRunApplicationWrite === undefined) throw previewUnavailable();
              await input.host.admitDryRun?.(requested as SourceTargetV1);
              const { application, ...dry } = await input.host.dryRunApplicationWrite(
                requested as SourceTargetV1,
                {
                  context: trusted,
                  ...(basis === undefined ? {} : { basis }),
                  applicationWrite: owned,
                  ...rewrites,
                  ...(ownedMetadata === undefined ? {} : { metadata: ownedMetadata }),
                  ...(relayed === undefined ? {} : { confirmation: relayed }),
                },
              );
              return wrapper(
                {
                  ...dry,
                  diagnostics: dry.diagnostics.map(serveRegisteredDiagnosticV1),
                  ...(application === undefined
                    ? {}
                    : {
                        entries: servedAddressesV1(application.entries),
                        ...(application.areaDiagnostics === undefined
                          ? {}
                          : { areaDiagnostics: application.areaDiagnostics }),
                      }),
                },
                undefined,
                true,
              );
            }
            const result = await input.host.mutate(requested, {
              context: trusted,
              ...(basis === undefined ? {} : { basis }),
              operation: "application-write",
              applicationWrite: owned,
              routable: true,
              ...rewrites,
              ...(ownedMetadata === undefined ? {} : { metadata: ownedMetadata }),
              ...(relayed === undefined ? {} : { confirmation: relayed }),
            });
            return await servedWrite(result, () =>
              applicationWriteToolResultV1(
                { ...result, diagnostics: result.diagnostics.map(serveRegisteredDiagnosticV1) },
                projectTarget,
              ),
            );
          }
          const adapter = MUTATIONS[spec.name];
          if (
            adapter === undefined &&
            !LIFECYCLE.has(spec.name) &&
            Object.keys(request).some(
              (key) =>
                spec.name !== "accept_draft" || (key !== "confirmation" && key !== "metadata"),
            )
          )
            throw user("Draft operations have no source grammar fields");
          if (
            spec.name === "set_program_profile" &&
            (requested.kind !== "program" ||
              Object.keys(request).length !== 1 ||
              (request.programProfile !== null &&
                request.programProfile !== "strict" &&
                request.programProfile !== "relaxed"))
          )
            throw user(
              "Program profile lifecycle requires its program target and supported programProfile",
            );
          if (
            spec.name === "set_program_attachment" &&
            (requested.kind !== "program" ||
              Object.keys(request).some((key) => key !== "attachment" && key !== "base") ||
              !Object.hasOwn(request, "attachment"))
          )
            throw user(
              "set_program_attachment requires its program target and one attachment field, and takes base",
            );
          const programAttachment =
            spec.name === "set_program_attachment"
              ? ownSourceTargetAttachmentDeclarationV1(
                  request.attachment,
                  "attachment",
                  ownSourceTargetHandleBaseV1(request.base),
                )
              : undefined;
          const confirmation =
            request.confirmation === undefined
              ? undefined
              : relayedConfirmation(request.confirmation, spec.name);
          const metadata =
            spec.name === "accept_draft" && request.metadata !== undefined
              ? parseRevisionMetadataInputV1(request.metadata)
              : undefined;
          const result = await input.host.mutate(requested, {
            context: trusted,
            ...(basis === undefined ? {} : { basis }),
            ...(confirmation === undefined ? {} : { confirmation }),
            ...(metadata === undefined ? {} : { metadata }),
            ...(renames === undefined ? {} : { renames }),
            ...(renameAnswers === undefined ? {} : { renameAnswers }),
            ...(adapter === undefined
              ? spec.name === "set_program_profile"
                ? {
                    operation: "set-program-profile" as const,
                    programProfile: request.programProfile as InterpreterProfile | null,
                  }
                : spec.name === "set_program_attachment"
                  ? {
                      operation: "set-program-attachment" as const,
                      programAttachment: programAttachment!,
                    }
                  : {
                      operation:
                        spec.name === "accept_draft"
                          ? ("accept-draft" as const)
                          : ("discard-draft" as const),
                    }
              : { adapter, request }),
          });
          return await servedWrite(result, async () => ({
            ...result,
            ...(adapter === undefined ? {} : writtenPaths(spec.name, request, result)),
            ...(adapter === undefined || result.status !== "drafted"
              ? {}
              : { note: draftedNote(spec.name) }),
            diagnostics: (adapter === undefined
              ? result.diagnostics
              : [
                  ...(await servedEditDiagnostics(
                    spec.name,
                    request,
                    result,
                    async () => (await input.host.observe(result.target, key, "draft")).files,
                  )),
                  ...replacementSkipNoticesV1(request, result.replacements),
                ]
            ).map(serveRegisteredDiagnosticV1),
          }));
        }
        if (spec.name === APPLICATION_READ_TOOL_NAME_V1) {
          // A program has no application projection.
          if (requested.kind !== "project")
            throw applicationReadRequestShapeErrorV1(
              "application_read reads the project's application; a program has none",
              "target",
              "project",
            );
          if (input.host.applicationProjection === undefined)
            throw Object.assign(
              new Error("The application projection is unavailable on this host"),
              {
                code: "KST_INTERNAL_FAULT",
                fault: "system",
                repair: {
                  id: "report-system-fault",
                  params: { reason: "application-projection-unavailable" },
                },
              },
            );
          const owned = ownApplicationReadRequestV1(request);
          const read = await input.host.applicationProjection(requested, {
            attachmentKey: key,
            request: owned,
          });
          if (read.kind === "refused")
            return wrapper({
              revision: 1,
              outcome: "refused",
              diagnostics: read.diagnostics.map(serveRegisteredDiagnosticV1),
            });
          return wrapper(
            applicationReadToolResultV1(
              {
                target: requested,
                basis: read.basis,
                draftBasis: read.draftBasis,
                draft: read.draft,
              },
              read.result,
            ),
            APPLICATION_READ_TOOL_NAME_V1,
          );
        }
        // Only a create's mutation call omits the Program ID.
        if (requested.kind === "program" && requested.programId === undefined)
          throw user(UNNAMED_OBSERVATION);
        const target: SourceTargetV1 = requested;
        if (dryRun) {
          // A dry run assesses what view draft would submit; view accepted is read-only and submits nothing.
          const { view = "draft", ...script } = request;
          if (view !== "draft")
            throw user('bash with dryRun takes only view "draft"', undefined, undefined, {
              component: BASH_TOOL_NAME_V1,
              reason: "request-shape",
              field: "view",
            });
          assertPreviewAvailable();
          return await previewBash(
            target,
            script,
            key,
            context.guidance ?? input.guidance,
            context.attachments,
            signal,
          );
        }
        if (spec.name === BASH_TOOL_NAME_V1)
          return await runBash(
            target,
            request,
            trusted,
            key,
            context.guidance ?? input.guidance,
            context.attachments,
            signal,
          );
        if (spec.name === "recover_write") {
          if (Object.keys(request).length !== 0)
            throw user("Recovery has no model fields; it uses trusted invocation metadata");
          // A script still running under this id records its edit when it submits: recover after it settles.
          await bashRuns.get(trusted.invocationId)?.value.catch(() => undefined);
          const result = await input.host.recover(target, trusted.invocationId);
          if (result === null)
            return wrapper({ revision: 1, target, outcome: "unknown-invocation", result: null });
          return await recoveredWriteResult(target, result, projectTarget);
        }
        if (
          spec.name === "template_instance_list" ||
          spec.name === "template_instance_read" ||
          spec.name === "assembly_list" ||
          spec.name === "assembly_read"
        ) {
          const assembly = spec.name.startsWith("assembly_");
          const list = spec.name.endsWith("_list");
          if ((assembly ? input.host.assemblies : input.host.instances) === undefined)
            throw Object.assign(
              new Error(
                `${assembly ? "Assemblies" : "Template instances"} are unavailable on this host`,
              ),
              {
                code: "KST_INTERNAL_FAULT",
                fault: "system",
                repair: {
                  id: "report-system-fault",
                  params: {
                    reason: assembly
                      ? "catalog-assemblies-unavailable"
                      : "catalog-instances-unavailable",
                  },
                },
              },
            );
          const extra = Object.keys(request).find((field) => list || field !== "id");
          if (extra !== undefined)
            throw user(
              `${spec.name} takes ${list ? "no fields" : "only id"}, not ${extra}`,
              undefined,
              undefined,
              { component: spec.name, reason: "request-shape", field: extra },
            );
          const id = list ? "" : catalogId(spec.name, request.id);
          const observed = assembly
            ? await input.host.assemblies!(target, {
                attachmentKey: key,
                query: list ? { kind: "assembly-list" } : { kind: "assembly-read", id },
              })
            : await input.host.instances!(target, {
                attachmentKey: key,
                query: list ? { kind: "list" } : { kind: "read", id },
              });
          const { result } = observed;
          if (result.kind === "refused")
            return wrapper({
              revision: 1,
              outcome: "refused",
              diagnostics: result.diagnostics.map(serveRegisteredDiagnosticV1),
            });
          if (result.kind === "planned")
            throw new TypeError("A catalog observation returned a mutation plan");
          const { kind, ...domain } =
            result.kind === "read"
              ? {
                  ...result,
                  instance: {
                    ...result.instance,
                    record: servedInstanceRecord(result.instance.record),
                  },
                }
              : result;
          return wrapper({
            revision: 1,
            target,
            basis: observed.basis,
            draftBasis: observed.draftBasis,
            draft: observed.draft,
            outcome: kind === "listed" || kind === "assemblies" ? "listed" : "read",
            ...domain,
            diagnostics: [],
          });
        }
        if (spec.name === "template_search" || spec.name === "template_read") {
          let query: SourceTargetTemplateQueryV1;
          if (spec.name === "template_search") {
            if (Object.keys(request).length !== 0)
              throw new TypeError("template_search takes no arguments");
            query = { kind: "list" };
          } else {
            const { template, fills, params, ...extra } = request;
            if (Object.keys(extra).length !== 0)
              throw new TypeError("template_read takes template, fills and params");
            if (isLibraryRef(template, "recipe")) {
              if (fills !== undefined) throw new TypeError("A recipe read takes params, not fills");
              query = {
                kind: "read-recipe",
                recipe: template.recipe,
                ...(params === undefined
                  ? {}
                  : { params: ownSourceTargetBlueprintParamsV1(params) }),
              };
            } else if (isLibraryRef(template, "blueprint")) {
              if (fills !== undefined)
                throw new TypeError("A blueprint read takes params, not fills");
              query = {
                kind: "read-blueprint",
                blueprint: template.blueprint,
                params: params === undefined ? {} : ownSourceTargetBlueprintParamsV1(params),
              };
            } else {
              if (params !== undefined)
                throw new TypeError("A template read takes fills; params belong to a blueprint");
              query = {
                kind: "read",
                template: ownSourceTargetTemplateRefV1(template),
                fills: fills === undefined ? {} : ownSourceTargetTemplateFillsV1(fills),
              };
            }
          }
          if (input.host.templates === undefined)
            throw Object.assign(new Error("Template tools are unavailable on this host"), {
              code: "KST_INTERNAL_FAULT",
              fault: "system",
              repair: { id: "report-system-fault", params: { reason: "templates-unavailable" } },
            });
          const observed = await input.host.templates(target, { attachmentKey: key, query });
          const envelope = {
            revision: 1,
            target,
            basis: observed.basis,
            draftBasis: observed.draftBasis,
            draft: observed.draft,
          };
          const { result } = observed;
          if (result.kind === "refused")
            return wrapper({
              revision: 1,
              outcome: "refused",
              diagnostics: result.diagnostics.map(serveRegisteredDiagnosticV1),
            });
          if (result.kind === "listed") {
            // Recipes, then blueprints first: what covers more of a request is preferred to its parts.
            const templates = [
              ...(result.recipes ?? []).map((row) => ({ kind: "recipe", ...(row as object) })),
              ...result.blueprints.map((row) => ({ kind: "blueprint", ...(row as object) })),
              // A template's slots and the rest of its description are template_read's; they would
              // be most of this listing, and it chooses among 70 templates to read about 6.
              ...result.templates.map((row) => {
                const {
                  slots: _slots,
                  description,
                  ...summary
                } = row as {
                  slots?: unknown;
                  description?: string;
                };
                return {
                  kind: "template",
                  ...summary,
                  ...(description === undefined ? {} : { description: firstSentence(description) }),
                };
              }),
            ];
            return wrapper({
              ...envelope,
              outcome: "listed",
              templates,
              diagnostics: result.diagnostics.map(serveRegisteredDiagnosticV1),
            });
          }
          const { kind, diagnostics, ...domain } = result;
          return wrapper({
            ...envelope,
            outcome: kind === "blueprint" || kind === "recipe" ? "read" : kind,
            ...domain,
            ...("slots" in domain ? { slots: domain.slots.map(withoutLongTemplateList) } : {}),
            diagnostics: diagnostics.map(serveRegisteredDiagnosticV1),
          });
        }
        if (spec.name === "resolve_target") {
          const resolveRequest = ownResolveTargetRequestV1(request);
          const observed = await input.host.observe(target, key, "draft");
          const resolved = await input.resolveTarget!({
            observation: observed,
            request: resolveRequest,
            ...(signal === undefined ? {} : { signal }),
          });
          return wrapper(
            servedAddressesV1({
              revision: 1,
              target,
              basis: observed.basis,
              draftBasis: observed.draftBasis,
              draft: observed.draft,
              ...(observed.execution === undefined ? {} : { execution: observed.execution }),
              diagnostics: [],
              outcome: resolved.outcome,
              decidedBy: resolved.decidedBy,
              matches: resolved.matches,
              noneFits: resolved.noneFits,
              offered: resolved.offered,
            }),
          );
        }
        const decoded =
          spec.name === "source_list"
            ? ownListSourceRequestV3(request)
            : spec.name === "source_read"
              ? ownReadSourceRequestV3(request)
              : spec.name === "source_search"
                ? ownSearchSourceRequestV3(request)
                : undefined;
        const observed = await input.host.observe(target, key, decoded?.view ?? "draft");
        const envelope = {
          revision: 1,
          target,
          basis: observed.basis,
          draftBasis: observed.draftBasis,
          draft: observed.draft,
          ...(observed.execution === undefined ? {} : { execution: observed.execution }),
          diagnostics: [] as readonly GateDiagnostic[],
        };
        const selected = decoded!;
        const { cursor, ...selection } = selected;
        const identity = hashCanonicalId(
          "b3:",
          UTF8.encode(
            canonical({
              target,
              basis: observed.basis,
              draftBasis: observed.draftBasis,
              draft: selected.view === "draft" ? observed.draft : null,
              files: observed.files,
              tool: spec.name,
              selection,
            }),
          ),
        );
        let offset = 0;
        if (cursor !== undefined) {
          const bytes = Buffer.from(cursor, "base64url");
          if (bytes.toString("base64url") !== cursor) throw user("Source cursor is not canonical");
          const retained: unknown = JSON.parse(bytes.toString("utf8"));
          const row = retained as { identity?: unknown; offset?: unknown };
          if (
            canonical(retained) !== canonical({ identity: row.identity, offset: row.offset }) ||
            row.identity !== identity ||
            !Number.isSafeInteger(row.offset) ||
            (row.offset as number) < 0
          )
            throw user(
              "Source continuation no longer names the same target bytes",
              "KST_SOURCE_TARGET_STALE",
              "reread-source-basis",
              { reason: "expected-hash" },
            );
          offset = row.offset as number;
        }
        let rows: readonly unknown[];
        let limit: number;
        if (spec.name === "source_list") {
          const own = selected as ReturnType<typeof ownListSourceRequestV3>;
          rows = matchingSourceFilesV1(
            observed.files.filter((file) => file.path.startsWith(own.pathPrefix ?? "")),
            own.match,
          ).map((file) => ({
            path: file.path,
            contentHash: sourceContentHashSync(UTF8.encode(file.source)),
            utf8Bytes: UTF8.encode(file.source).byteLength,
            lineCount: lines(file.source).length,
          }));
          limit = own.limit ?? PATCH_LIMITS_V1.listDefaultLimit;
        } else if (spec.name === "source_read") {
          const own = selected as ReturnType<typeof ownReadSourceRequestV3>;
          // A file this draft deleted is told apart from a path that never existed.
          const accepted =
            own.view !== "accepted" &&
            observed.draft.dirty &&
            own.selections.some(
              (selection) => !observed.files.some((file) => file.path === selection.path),
            )
              ? await input.host.observe(target, key, "accepted")
              : undefined;
          const failures: GateDiagnostic[] = [];
          const fail = (error: Error): readonly [] => {
            failures.push(serveRegisteredDiagnosticV1(codedDiagnosticFrom(error, spec.name)));
            return [];
          };
          rows = own.selections.flatMap((selection) => {
            const file = observed.files.find((file) => file.path === selection.path);
            if (file === undefined)
              return fail(
                accepted?.files.some((row) => row.path === selection.path) === true
                  ? user(
                      `${JSON.stringify(selection.path)} is deleted in this conversation's working draft (pending, not saved); read it with view:"accepted", ` +
                        "add it again as a new file (Add File, or source_edit write), or discard_draft to restore the accepted source",
                      "KST_SOURCE_PATH_CONFLICT",
                      "choose-supported-source-path",
                      { path: selection.path, reason: "deleted-in-draft" },
                    )
                  : observed.allowsWrite !== undefined && !observed.allowsWrite(selection.path)
                    ? user(`Source path does not belong to this target: ${selection.path}`)
                    : user(
                        `No file ${JSON.stringify(selection.path)} exists in this target's current revision` +
                          (observed.draft.dirty && own.view !== "accepted"
                            ? " or this conversation's working draft"
                            : "") +
                          ": it was never written, or a save removed it (a template or assembly change can remove a page file). " +
                          "Call source_list to see the files that exist; to add this file, call source_edit write with its complete source.",
                        "KST_SOURCE_PATH_CONFLICT",
                        "choose-supported-source-path",
                        { path: selection.path, reason: "missing-source" },
                      ),
              );
            const sourceLines = lines(file.source);
            const start = selection.startLine ?? 1;
            if (start > sourceLines.length + 1)
              return fail(user(`Source range begins beyond ${selection.path}`));
            const excerpt = sourceLines.slice(
              start - 1,
              start - 1 + (selection.lineCount ?? PATCH_LIMITS_V1.readDefaultLineCount),
            );
            return [
              {
                path: file.path,
                contentHash: sourceContentHashSync(UTF8.encode(file.source)),
                startLine: start,
                lineCount: excerpt.length,
                totalLines: sourceLines.length,
                continues: start - 1 + excerpt.length < sourceLines.length,
                text: excerpt.join(""),
              },
            ];
          });
          // Nothing to read is a refusal; otherwise the first page reports what it left out.
          if (rows.length === 0 && failures.length > 0)
            return wrapper({ revision: 1, outcome: "refused", diagnostics: failures });
          if (offset === 0) envelope.diagnostics = failures;
          limit = rows.length;
        } else {
          const own = selected as ReturnType<typeof ownSearchSourceRequestV3>;
          rows = observed.files
            .filter((file) => file.path.startsWith(own.pathPrefix ?? ""))
            .flatMap((file) =>
              lines(file.source).flatMap((line, index) => {
                const matches: unknown[] = [];
                let column = line.indexOf(own.query);
                while (column >= 0) {
                  const text = line.replace(/[\r\n]+$/u, "");
                  matches.push({
                    path: file.path,
                    contentHash: sourceContentHashSync(UTF8.encode(file.source)),
                    line: index + 1,
                    column: column + 1,
                    endColumn: column + own.query.length + 1,
                    preview: sourceSearchPreviewV1(text, own.query, column),
                  });
                  column = line.indexOf(own.query, column + own.query.length);
                }
                return matches;
              }),
            );
          limit = own.limit ?? PATCH_LIMITS_V1.searchDefaultLimit;
        }
        if (offset > rows.length)
          throw user("Source cursor offset exceeds the selected population");
        let page = rows.slice(offset, offset + limit);
        while (true) {
          const nextCursor =
            offset + page.length < rows.length
              ? Buffer.from(canonical({ identity, offset: offset + page.length })).toString(
                  "base64url",
                )
              : null;
          try {
            return wrapper({
              ...envelope,
              outcome:
                spec.name === "source_list"
                  ? "listed"
                  : spec.name === "source_search"
                    ? "searched"
                    : "read",
              rows: page,
              nextCursor,
            });
          } catch (error) {
            if (page.length <= 1) throw error;
            page = page.slice(0, -1);
          }
        }
      } catch (error) {
        // A cancelled script is the call's cancellation, as the transport reports it, not a refusal.
        if (spec.name === BASH_TOOL_NAME_V1 && signal?.aborted === true) throw error;
        const diagnostic =
          error instanceof MissingAttachmentKeyError
            ? {
                ...codedDiagnosticFrom(error, spec.name),
                message:
                  "This source target requires a durable conversation key. Supply trusted attachment metadata before reading or editing its retained working source.",
              }
            : isCodedError(error)
              ? codedDiagnosticFrom(error, spec.name)
              : error instanceof TypeError || error instanceof SyntaxError
                ? {
                    code: "KST_SOURCE_REQUEST_INVALID",
                    fault: "user" as const,
                    message: error.message,
                    repair: {
                      id: "fix-source-request",
                      params: {
                        component: spec.name,
                        reason: "request-shape",
                        ...(error instanceof CatalogFillShapeError
                          ? { field: error.field, expected: error.expected }
                          : {}),
                      },
                    },
                  }
                : codedDiagnosticFrom(error, spec.name);
        return wrapper({
          revision: 1,
          outcome: "refused",
          diagnostics: [diagnostic, ...(refusalNotices.get(error as object) ?? [])].map(
            serveRegisteredDiagnosticV1,
          ),
        });
      }
    };
  return createProtocolToolSurfaceV1(
    tools,
    specs,
    specs.map((spec) => spec.name),
    Object.fromEntries(specs.map((spec) => [spec.name, [spec.inputSchema]])),
    { forwardCallSignal: true },
  );
}
