import type { ReplacementOutcomeV1 } from "./source-edit-v1.js";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "./project-history-contract.js";
import {
  isBindingNameAtom,
  isCanonicalProjectModulePath,
  snapshotJsonValue,
  type InstanceRecordV1,
  type JsonValue,
} from "@karst/nf-core";
import type {
  NfCollectionFieldV1,
  NfModuleChangeV1,
  NfNodeHandleV1,
  NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import {
  CATALOG_ASSEMBLY_ID_PATTERN_V1,
  CATALOG_INSTANCE_ID_PATTERN_V1,
} from "./catalog-tool.schemas.js";
import { ownSourceRouteRefV1 } from "./source-route-ref.js";
import type { SourceRouteRefV1 } from "./source-facts.js";
/** Standard source targets. Project and program heads remain distinct. */
import {
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-authoring-wire";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ApplicationAppUpdateOutcomeV1 } from "./app-settings.js";
import type {
  ApplicationRelatedListV1,
  ApplicationRoutedMarkerV1,
  ApplicationWriteResultV1,
} from "./application-projection-contract.js";
import {
  AuthoredSiteRosterError,
  isAuthoredSiteHandleBase,
  joinAuthoredSiteHandle,
  parseAuthoredSiteHandle,
  splitAuthoredSiteHandle,
  validateAuthoredSiteAddress,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
} from "@karst/atlas";
import { fieldText } from "./prompt-fragment.js";
import {
  sourceControlCharacterMessageV1,
  sourceControlCharacterV1,
} from "./source-control-characters.js";
import {
  parseApplicationDeclarationIdV1,
  type ApplicationDeclarationIdV1,
} from "./application-declaration-id.js";

export type SourceTargetV1 =
  | Readonly<{ kind: "project" }>
  | Readonly<{ kind: "program"; programId: string }>;
/**
 * A create's target may name no Program ID: an ephemeral create's is minted by the host, a durable
 * create's is its source's root slug (`unnamedCreateRootSlugV1`), and every result names it. Only
 * a caller's source edit carries this form; `name` binds a mount and takes the ephemeral basis.
 */
export type SourceTargetUnnamedV1 = Readonly<{
  kind: "program";
  programId?: undefined;
  name?: string;
}>;
export type SourceTargetRequestV1 = SourceTargetV1 | SourceTargetUnnamedV1;
/** The write tools that take `dryRun`. */
export const SOURCE_DRY_RUN_TOOLS_V1: ReadonlySet<string> = new Set([
  "apply_patch",
  "source_edit",
  "bash",
  "application_write",
]);
/**
 * The call assesses its proposal and changes nothing. The surface routes on this and the Pi bridge
 * lifts its mutation fence on it, so the two can never disagree about which calls may write.
 */
export const isSourceDryRunV1 = (tool: string, args: Readonly<Record<string, unknown>>): boolean =>
  SOURCE_DRY_RUN_TOOLS_V1.has(tool) && args.dryRun === true;
/** Derived from the store holding the program: memory means ephemeral, a saved head durable. */
export type SourceTargetPersistenceV1 = "ephemeral" | "durable";
/**
 * Create intent may select `persistence`; omission is durable, so the canonical durable create
 * carries none. Updates cannot change persistence; only `save_program` does.
 */
export type SourceTargetBasisV1 =
  | Readonly<{ kind: "project"; snapshot: ProjectSnapshotV3 }>
  | Readonly<{ kind: "program"; intent: "create"; head: null; persistence?: "ephemeral" }>
  | Readonly<{ kind: "program"; intent: "update"; head: `mpr1_b3:${string}` }>;
export interface TargetSourceFileV1 {
  readonly path: string;
  readonly source: string;
}
export interface SourceTargetDraftV1 {
  readonly generation: number;
  readonly dirty: boolean;
  readonly invalidated: boolean;
}
export interface SourceTargetResultV1 {
  readonly revision: 1;
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  readonly status:
    | "saved"
    | "unchanged"
    | "drafted"
    | "refused"
    | "uncertain"
    | "discarded"
    | "confirmation-required";
  /**
   * The policy's reasons, and the rows of the project database the change would not fit.
   * `reasons` is empty when only misfits ask; only the person answers misfits.
   * Rename questions ask first and alone: the agent answers them by declaring renames on
   * `accept_draft`, or the person in Helm or with `karst confirm`. `renames` repeats the
   * answers taken, which a person's confirm carries again with its choices.
   * `prefilledChoices` is output only: the person's earlier choices, keyed by listed misfit ids, that
   * a form shows as its starting point. Present only beside `misfits`, never empty, never sent by an agent.
   */
  readonly confirmation?: {
    readonly operationId: string;
    readonly assessmentId: `aa2_b3:${string}`;
    readonly reasons: readonly string[];
    readonly misfits?: readonly HistoryShapeMisfitV1[];
    readonly prefilledChoices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
    readonly renameQuestions?: readonly HistoryShapeRenameQuestionV1[];
    readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
  };
  readonly draft: SourceTargetDraftV1;
  /** The saved revision's basis; it asserts no rendering, which `rendered` reports. */
  readonly savedBasis?: SourceTargetBasisV1;
  /**
   * A saved project write in a conversation with a question host: what the pages subscribed to it
   * showed of the save (Render evidence, `helm.md`). Never shed by the result bound.
   */
  readonly rendered?: SourceTargetRenderedV1;
  /** Program targets: the program's persistence after this call. */
  readonly persistence?: SourceTargetPersistenceV1;
  /** Program targets: the latest complete admitted revision, in memory or saved; null before the first. */
  readonly settledHead?: `mpr1_b3:${string}` | null;
  /** Program targets: the durably saved head; null while the program is ephemeral or has none. */
  readonly savedHead?: `mpr1_b3:${string}` | null;
  /**
   * An unnamed ephemeral create: its source's `karst-programs/<slug>/` root (`from`) and the
   * minted program's root (`to`) the host moved every path to.
   */
  readonly rebasedRoot?: { readonly from: string; readonly to: string };
  readonly diagnostics: readonly GateDiagnostic[];
  /**
   * A refused result whose diagnostics are byte-identical to the previous refused result on the
   * same draft. `draftUnchanged`: an admission refusal of the same draft source as that one. The
   * first field a too-large result sheds.
   */
  readonly repeat?: { readonly note: string; readonly draftUnchanged?: true };
  /** A result too large to send whole: the fields it left out and the diagnostics dropped from its end (#1155). */
  readonly omitted?: { readonly fields: readonly string[]; readonly diagnostics: number };
  /** Literal operations applied by this request; counts describe processing, not final net delta. */
  readonly replacements?: readonly ReplacementOutcomeV1[];
  /**
   * `apply_patch` and `source_edit` (refused ones too), and a `bash` row's `edit`: the paths the
   * agent's request wrote, moved or deleted, which the tool surface adds; the text is the agent's,
   * so it is not repeated. A patch that does not parse has none. Then, on a save of a draft
   * (`accept_draft`, or an edit on a dirty draft), every other path the draft changed; a shed
   * `modules` leaves its paths here.
   */
  readonly paths?: readonly string[];
  /** A routed `instance.create`: the created template instance. */
  readonly template?: SourceTargetTemplateFillOutcomeV1;
  /** The template instance a routed `instance.update`, `instance.detach` or `instance.remove` changed. */
  readonly instance?: string;
  /** A routed `instance.remove` and `assembly.remove`: what the removal took and left. */
  readonly removal?: SourceTargetCatalogRemovalV1;
  /**
   * The assembly the call changed. A routed `assembly.create` reports the created record's module,
   * blueprint and parameters, with `parts` and `covered` beside it; an update reports the id.
   * `part` names the one membership a detach released: `assembly.detach` with a part key,
   * or an `instance.detach` of a part, which its assembly record lists `detached`.
   */
  readonly assembly?:
    | SourceTargetAssemblyOutcomeV1["assembly"]
    | Readonly<{ id: string; part?: string }>;
  /** A routed `assembly.create`: every part, created parts first, then borrowed collection parts. */
  readonly parts?: SourceTargetAssemblyOutcomeV1["parts"];
  /** A routed `assembly.create`: slot coverage of every created part. */
  readonly covered?: boolean;
  /** A routed `assembly.create`: paths skipped by initial live preparation, as on `template`. */
  readonly skippedChecks?: SourceTargetAssemblyOutcomeV1["skippedChecks"];
  /** `set_program_attachment`: the contract the saved head records, or null when it declares none. */
  readonly attachment?: SourceTargetAttachmentContractV1 | null;
  /**
   * Host `catalog-instance-create-set` (no model tool): each entry's outcome in request order, a
   * template instance's or an assembly's. `covered` is slot coverage only; it says
   * nothing about whether the save took the fast path.
   */
  readonly templates?: readonly SourceTargetTemplateOutcomeV1[];
  /**
   * A saved assembly update or upgrade: by part key, the override addresses of each part it
   * removed, now gone with its record.
   */
  readonly dropped?: Readonly<Record<string, readonly string[]>>;
  /** Modules an NF operation batch wrote: a spliced module's exact changed lines, or that it was reprinted or created. */
  readonly modules?: readonly SourceTargetModuleChangeV1[];
  /**
   * `application_write`: each entry's outcome, and on a
   * saved write the area problems naming what it touched; the tool serves them beside the envelope.
   */
  readonly application?: ApplicationWriteResultV1;
  /**
   * An `application_write` the coordinator ran on the catalog path: its one entry's kind. The result
   * holds that path's outcomes at the top; the tool serves them in `entries[0]`.
   */
  readonly routed?: ApplicationRoutedMarkerV1;
  /** A routed CRUD `assembly.create`: each relationship field's related list, skipped `draft`; served in `entries[0]`. */
  readonly related?: readonly ApplicationRelatedListV1[];
  /** An `app.update`: the settings after it and its low-contrast pairs; served as `entries[0].app` and notes. */
  readonly app?: ApplicationAppUpdateOutcomeV1;
}
/**
 * A failure a page reported on the save, counted, bounded and stripped (`pageFailureOf`), or a
 * component Karst's preview lock refused (`previewLockFailureOf`), which fails no page.
 */
export interface SourceTargetPageFailureV1 {
  /** The slot or declaration, e.g. `src/app.tsx#App`. */
  readonly component?: string;
  readonly code: string;
  /** `causeCode`, e.g. `KST_INTERPRETED_FORM_UNSUPPORTED`: ASCII letters, digits, `_ . : $ -`, at most 64 characters. */
  readonly cause?: string;
  /** At most 240 characters. */
  readonly message?: string;
  /**
   * `system` when Karst caused the failure, not the component (KST_QUERY_PRODUCER_INVARIANT_BROKEN: the
   * component's managed read failed on a deterministic host fault); the result's `diagnosticGuide`
   * carries no `stop` for it: the write saved. `user` under KST_PREVIEW_BLOCKS_DATA_ACCESS or
   * KST_PREVIEW_BLOCKS_UPLOAD_GRANT: Karst's preview lock refused the component's server call; it
   * fails no page, its page shows nothing of the save, and the guide says to retry.
   */
  readonly fault?: "user" | "system";
}
/** A server failure recorded during the call: the entry and its text, at most 240 characters. */
export interface SourceTargetServerFailureV1 {
  readonly entry: string;
  readonly text: string;
}
export interface SourceTargetRenderedPageV1 {
  /** The page's pathname; absent when it did not report or reported none. */
  readonly route?: string;
  readonly update: "in-place" | "reloaded" | "kept-previous" | "no-report";
  /** The save's paths the page has a mounted component from. */
  readonly shows: readonly string[];
  /** The page's server calls still in flight when it reported, when above zero. */
  readonly loading?: number;
  readonly failures: readonly SourceTargetPageFailureV1[];
}
/**
 * `rendered` on a saved project result: at most 4 pages, 4 failures per page, 4 server failures
 * and 8 `notShown` paths, and 2 KiB in all; `omitted` counts what the bounds cut.
 */
export interface SourceTargetRenderedV1 {
  readonly outcome: "shown" | "partly-shown" | "failed" | "not-observed";
  readonly reason?:
    | "not-served"
    | "superseded"
    | "no-page"
    | "timeout"
    | "tracking-off"
    | "still-loading"
    | "preview-lock"
    | "not-shown"
    | "no-component";
  /** Only when `reason` is `not-served` and the delivery's hold was kept; `message` at most 240 characters. */
  readonly held?: { readonly code: string; readonly message: string };
  readonly pages?: readonly SourceTargetRenderedPageV1[];
  readonly notShown?: readonly string[];
  readonly serverFailures?: readonly SourceTargetServerFailureV1[];
  /**
   * Only on `partly-shown`, or `not-observed` with `not-shown`, when the conversation's `app_observe`
   * can run in the tab that sent the turn: observing would show what the pages did not. `routes`
   * names at most 4 routes with no parameter that open a `notShown` path, from what the host held at
   * the save; it may be empty, and the bound cuts it first.
   */
  readonly observe?: { readonly routes: readonly string[] };
  readonly omitted?: {
    readonly pages?: number;
    readonly notShown?: number;
    /** Paths cut from the `shows` of pages with a failure, to keep their failures. */
    readonly shows?: number;
    readonly failures?: number;
    readonly serverFailures?: number;
  };
}
/**
 * `application_write` with `dryRun`: what the write of the same request would report. Nothing changed
 * and nothing records it. `previewed` is a batch stopped where it would save: its entries, without
 * what only a saved revision says (`area`, `rule`, `moved`, `areaDiagnostics`), and whether the
 * policy would ask for confirmation of this request. `confirmation` is absent otherwise.
 */
export interface SourceTargetApplicationDryRunV1 {
  readonly revision: 1;
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  readonly draft: SourceTargetDraftV1;
  readonly diagnostics: readonly GateDiagnostic[];
  readonly outcome: "previewed" | "unchanged" | "refused";
  readonly application?: ApplicationWriteResultV1;
  readonly confirmation?:
    | { readonly required: false }
    | { readonly required: true; readonly reasons: readonly string[] };
  readonly modules?: readonly SourceTargetModuleChangeV1[];
  readonly skippedChecks?: SourceTargetResultV1["skippedChecks"];
}
/**
 * How a catalog create or update wrote one module. `spliced`: `diff` holds
 * every changed line as `@@` blocks of ` `/`-`/`+` lines against the text the call started from,
 * the accepted head on a clean draft or the working draft's text on a dirty one. `reprinted`: the
 * module was printed whole and is read again; `reason` names why it was not spliced.
 */
export type SourceTargetModuleChangeV1 = NfModuleChangeV1;
/**
 * What a node operation names a node by: its NF node handle with its occurrence (host callers), or,
 * where addresses are admitted (an `application_write` operation), the address
 * `application_read` drill-down lists for an element or value site. The coordinator resolves an
 * address to a node handle at the basis before planning.
 */
export type SourceTargetNfEditTargetV1 = Required<NfNodeHandleV1> | string;
/** Where `jsx.move` places an element among its destination's children; a sibling is named as the target is. */
export type SourceTargetJsxPlacementV1<
  T extends SourceTargetNfEditTargetV1 = Required<NfNodeHandleV1>,
> =
  | Readonly<{ kind: "first" }>
  | Readonly<{ kind: "last" }>
  | Readonly<{ kind: "before" | "after"; sibling: T }>;
/**
 * One operation of a host edit (`nf-edit`). Every node is named by its NF node handle with its
 * occurrence, a node of the accepted source (`T` admits addresses too). Element operations: one
 * attribute set or removed, or the text content of one element; `valueExpression` is TSX source.
 * Structural operations: `jsx.remove` of one element, `jsx.move` of one element to `placement` in
 * `parent`. A value operation: `expression.replace` of one expression, `source` TSX. Or
 * `collection.field.add`: new fields, as `collection()` descriptors in JSON, for one collection
 * declaration of a project module. The NF executor owns what each operation means.
 */
export type SourceTargetNfEditOperationV1<
  T extends SourceTargetNfEditTargetV1 = Required<NfNodeHandleV1>,
> =
  | SourceTargetNfNodeOperationV1<T>
  | Extract<NfOperationV1, { readonly kind: "collection.field.add" }>;
/** An `nf-edit` operation on one node: an element, structural or value operation. */
export type SourceTargetNfNodeOperationV1<
  T extends SourceTargetNfEditTargetV1 = Required<NfNodeHandleV1>,
> =
  | Readonly<{ kind: "jsx.property.set"; target: T; name: string; valueExpression: string }>
  | Readonly<{ kind: "jsx.property.remove"; target: T; name: string }>
  | Readonly<{
      kind: "jsx.content.set";
      target: T;
      content: Readonly<{ kind: "text"; text: string }>;
    }>
  | Readonly<{ kind: "jsx.remove"; target: T }>
  | Readonly<{ kind: "jsx.move"; target: T; parent: T; placement: SourceTargetJsxPlacementV1<T> }>
  | Readonly<{ kind: "expression.replace"; target: T; source: string }>;
/** The node operation kinds, in the order the contract lists them. */
export const SOURCE_TARGET_NF_NODE_OPERATION_KINDS_V1 = Object.freeze([
  "jsx.property.set",
  "jsx.property.remove",
  "jsx.content.set",
  "jsx.remove",
  "jsx.move",
  "expression.replace",
] as const satisfies readonly SourceTargetNfNodeOperationV1["kind"][]);
/** Element operations: an element edit holds any number of them, all on one element. */
export const SOURCE_TARGET_NF_ELEMENT_OPERATION_KINDS_V1: ReadonlySet<string> = new Set([
  "jsx.property.set",
  "jsx.property.remove",
  "jsx.content.set",
]);
/**
 * A host edit, saved as one change, in one of three forms; they never share an edit. An element
 * edit: `jsx.property.set`, `jsx.property.remove` and `jsx.content.set` on one element (every
 * target is the same node handle). A structural or value edit: exactly one `jsx.remove`,
 * `jsx.move` or `expression.replace`. `scope: "all"` records that the user agreed to change every
 * place the edited target appears (for a move, its source and its destination; for a value, its
 * declaration's every read); without it a target that is not proven to render once refuses KST_EDIT_SCOPE_AMBIGUOUS.
 * A collection edit: exactly one `collection.field.add` and no `scope`, on a project target; a
 * collection a template instance declares refuses KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE. Host callers (Helm, the classifier)
 * send this form; `application_write` takes one node operation per entry, which the coordinator
 * groups into this form.
 */
export type SourceTargetNfEditV1 = Readonly<{
  operations: readonly SourceTargetNfEditOperationV1[];
  scope?: "all";
}>;
/** A malformed `nf-edit`: KST_SOURCE_REQUEST_INVALID, `component` `nf-edit`, `field` under `nfEdit`, and `index` when one operation is at fault. */
export interface SourceTargetNfEditRefusalV1 {
  readonly code: "KST_SOURCE_REQUEST_INVALID";
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "fix-source-request";
    readonly params: Readonly<Record<string, JsonValue>>;
  };
}
export type SourceTargetNfEditOwnedV1 =
  | { readonly ok: true; readonly edit: SourceTargetNfEditV1 }
  | { readonly ok: false; readonly diagnostic: SourceTargetNfEditRefusalV1 };

/**
 * A request's `base`, `rosterId:modulePath`, under which its short handles name sites; absent when
 * the request sends none. Anything else throws a TypeError at field `base`.
 */
export function ownSourceTargetHandleBaseV1(value: unknown): string | undefined {
  if (value === undefined || isAuthoredSiteHandleBase(value)) return value;
  throw new CatalogFillShapeError(
    "base",
    "rosterId:modulePath",
    `base ${JSON.stringify(value)} is not a rosterId:modulePath: send the one on its block's head line`,
  );
}

/** `value` as the handle it names under `base`; one it names none of throws a TypeError naming `at`. */
function joinedAddress(value: string, base: string | undefined, at: string): string {
  const joined = joinSiteHandleV1(value, base, at);
  if (!joined.ok) throw new TypeError(joined.message);
  return joined.handle;
}

/**
 * `value` as the handle it names under `base` (`joinAuthoredSiteHandle`), or the refusal of it at
 * `at` (`siteHandleRefusalV1`).
 */
export function joinSiteHandleV1(
  value: string,
  base: string | undefined,
  at: string | undefined,
):
  | { readonly ok: true; readonly handle: string }
  | { readonly ok: false; readonly message: string } {
  const joined = joinAuthoredSiteHandle(base, value);
  return joined.ok
    ? joined
    : { ok: false, message: siteHandleRefusalV1(at, value, joined.reason, base) };
}

const COPY_AS_PRINTED =
  "Copy the row's short handle again, exactly as printed, from the block whose base you send. If " +
  "you no longer have that block, call application_read on the node again and copy base and short " +
  "handles from the new result.";

/**
 * The refusal of `value` at `at` (when given), which names no site under `base`. Site ids are
 * positions a save renumbers, so a short handle joins only the base a read printed it under (its
 * `@` tag says which): without `base` (`no-base`) the refusal leads with the call's `base` (one
 * resend repairs every short handle of that block), then the whole handle for another block, then
 * a fresh read; a short handle not printed under `base` (`not-printed`) and a whole handle whose
 * tag is not its own (`tag-mismatch`) say to copy the row again as printed. A whole handle sent
 * behind a `#` or `:` is named, without it, as the value to send.
 */
export function siteHandleRefusalV1(
  at: string | undefined,
  value: string,
  reason: "no-base" | "not-printed" | "tag-mismatch",
  base: string | undefined,
): string {
  const named = `${at === undefined ? "" : `${at} `}${JSON.stringify(value)}`;
  const whole = value.slice(1);
  if (splitAuthoredSiteHandle(whole.replace(/@[0-9a-f]{8}$/u, "")) !== undefined)
    return `${named} is a whole handle behind a leading ${value[0]}: send ${JSON.stringify(whole)}.`;
  if (reason === "not-printed")
    return `${named} was not printed under base ${JSON.stringify(base)}. ${COPY_AS_PRINTED}`;
  if (reason === "tag-mismatch")
    return `${named}'s tag does not match its base. ${COPY_AS_PRINTED}`;
  return (
    `${named} is a short handle and the call has no base. ` +
    "Resend the call with a top-level base: the base of the block you copied it from, whose first " +
    'line in the application_read result is "<list> <base>". ' +
    "A short handle from another block goes as its whole handle instead: that block's base followed " +
    "by the short handle, as one string. " +
    "If you no longer have that result, call application_read on the node again and copy base and " +
    "short handles from the new result."
  );
}

/** Operations that are their edit's only operation: one structural or value change of one node. */
const SOLE_NF_EDIT_OPERATIONS: ReadonlySet<string> = new Set([
  "jsx.remove",
  "jsx.move",
  "expression.replace",
]);

const asRecord = (item: unknown): Readonly<Record<string, unknown>> | undefined =>
  item !== null && typeof item === "object" && !Array.isArray(item)
    ? (item as Readonly<Record<string, unknown>>)
    : undefined;
/** `item` as an ordinary record with exactly `keys` and any of `optional`, or undefined. */
const closedRecord = (
  item: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> | undefined => {
  const row = asRecord(item);
  const proto = row === undefined ? undefined : (Object.getPrototypeOf(row) as unknown);
  if (row === undefined || (proto !== Object.prototype && proto !== null)) return undefined;
  const own = Reflect.ownKeys(row);
  return own.every(
    (key) => typeof key === "string" && (keys.includes(key) || optional.includes(key)),
  ) && keys.every((key) => Object.hasOwn(row, key))
    ? row
    : undefined;
};
const NODE_OPERATION_KEYS: Readonly<
  Record<SourceTargetNfNodeOperationV1["kind"], readonly string[]>
> = Object.freeze({
  "jsx.property.set": ["kind", "target", "name", "valueExpression"],
  "jsx.property.remove": ["kind", "target", "name"],
  "jsx.content.set": ["kind", "target", "content"],
  "jsx.remove": ["kind", "target"],
  "jsx.move": ["kind", "target", "parent", "placement"],
  "expression.replace": ["kind", "target", "source"],
});

/** A node operation's refusal: its reason, message, and `field` relative to the operation (`""` the operation itself). */
export type SourceTargetNfNodeOperationRefusalV1 = Readonly<{
  reason: "request-shape" | "unsupported-operation";
  message: string;
  field: string;
}>;

/**
 * Own one node operation (`SourceTargetNfNodeOperationV1`): closed, with exactly its kind's
 * fields and any of `optional` (an `application_write` operation's `scope`, which the caller owns).
 * Every node is an NF node handle with its occurrence, or with `addresses` instead a non-empty
 * address string, a short handle joined to `base`. A short handle without `base` refuses. A kind outside the node operations refuses
 * `unsupported-operation`, anything else malformed `request-shape`.
 */
export function ownSourceTargetNfNodeOperationV1(
  item: unknown,
  options: {
    readonly addresses: boolean;
    readonly optional?: readonly string[];
    /** The request's `base` (`ownSourceTargetHandleBaseV1`). */
    readonly base?: string;
  },
):
  | {
      readonly ok: true;
      readonly operation: SourceTargetNfNodeOperationV1<SourceTargetNfEditTargetV1>;
    }
  | ({ readonly ok: false } & SourceTargetNfNodeOperationRefusalV1) {
  const refused = (
    reason: SourceTargetNfNodeOperationRefusalV1["reason"],
    message: string,
    field: string,
  ) => ({ ok: false as const, reason, message, field });
  /** How `kind` names its nodes, as its refusals say it. */
  const named = (kind: string) =>
    !options.addresses
      ? 'an NF node handle { kind: "node", path, id, occurrence }'
      : kind === "expression.replace"
        ? "one value address string from application_read({ node, values: true })"
        : "one element address string from application_read({ node, elements: true })";
  /** The first address that names no site under `base`, at its field, with its refusal. */
  let unjoined: { readonly field: string; readonly message: string } | undefined;
  /** An owned NF node handle with its occurrence, or where addresses are admitted an address, or undefined. */
  const nodeTarget = (value: unknown, field: string): SourceTargetNfEditTargetV1 | undefined => {
    if (options.addresses) {
      if (typeof value !== "string" || value.length === 0) return undefined;
      const joined = joinSiteHandleV1(value, options.base, field);
      if (joined.ok) return joined.handle;
      unjoined ??= { field, message: joined.message };
      return undefined;
    }
    const handle = closedRecord(value, ["kind", "path", "id", "occurrence"]);
    return handle === undefined ||
      handle.kind !== "node" ||
      typeof handle.path !== "string" ||
      typeof handle.id !== "string" ||
      !Array.isArray(handle.occurrence) ||
      !handle.occurrence.every((step) => Number.isSafeInteger(step) && step >= 0)
      ? undefined
      : Object.freeze({
          kind: "node" as const,
          path: handle.path,
          id: handle.id,
          occurrence: Object.freeze([...(handle.occurrence as number[])]),
        });
  };
  const kind = asRecord(item)?.kind;
  if (typeof kind !== "string" || !Object.hasOwn(NODE_OPERATION_KEYS, kind)) {
    return refused(
      "unsupported-operation",
      `A node operation is ${SOURCE_TARGET_NF_NODE_OPERATION_KINDS_V1.join(", ")}, not ${typeof kind === "string" ? kind : "this operation"}`,
      "kind",
    );
  }
  const typed = kind as SourceTargetNfNodeOperationV1["kind"];
  const row = closedRecord(item, NODE_OPERATION_KEYS[typed], options.optional);
  if (row === undefined)
    return refused(
      "request-shape",
      `${kind} takes ${NODE_OPERATION_KEYS[typed].slice(1).join(", ")}${(options.optional ?? []).map((key) => `, ${key}?`).join("")}`,
      "",
    );
  const target = nodeTarget(row.target, "target");
  const parent = nodeTarget(row.parent, "parent");
  const placement = asRecord(row.placement);
  const anchored = placement?.kind === "before" || placement?.kind === "after";
  const place = closedRecord(row.placement, anchored ? ["kind", "sibling"] : ["kind"]);
  const sibling = anchored ? nodeTarget(place?.sibling, "placement.sibling") : undefined;
  if (unjoined !== undefined) return refused("request-shape", unjoined.message, unjoined.field);
  if (target === undefined)
    return refused("request-shape", `${kind} names its target by ${named(kind)}`, "target");
  // Source text the edit writes holds no control character but tab, LF and CR.
  for (const [field, text] of [
    ["valueExpression", row.valueExpression],
    ["content.text", asRecord(row.content)?.text],
    ["source", row.source],
  ] as const) {
    const found = typeof text === "string" ? sourceControlCharacterV1(text) : undefined;
    if (found !== undefined)
      return refused(
        "request-shape",
        sourceControlCharacterMessageV1(`${kind} ${field}`, found),
        field,
      );
  }
  if (typed === "jsx.property.set" || typed === "jsx.property.remove") {
    if (
      typeof row.name !== "string" ||
      (typed === "jsx.property.set" && typeof row.valueExpression !== "string")
    ) {
      return refused(
        "request-shape",
        `${kind} takes a name${typed === "jsx.property.set" ? " and a valueExpression as TSX source" : ""}`,
        "",
      );
    }
    return {
      ok: true,
      operation: Object.freeze(
        typed === "jsx.property.set"
          ? { kind: typed, target, name: row.name, valueExpression: row.valueExpression as string }
          : { kind: typed, target, name: row.name },
      ),
    };
  }
  if (typed === "jsx.content.set") {
    const content = closedRecord(row.content, ["kind", "text"]);
    if (content === undefined || content.kind !== "text" || typeof content.text !== "string")
      return refused(
        "request-shape",
        'jsx.content.set takes content { kind: "text", text }',
        "content",
      );
    return {
      ok: true,
      operation: Object.freeze({
        kind: typed,
        target,
        content: Object.freeze({ kind: "text" as const, text: content.text }),
      }),
    };
  }
  if (typed === "jsx.remove")
    return { ok: true, operation: Object.freeze({ kind: typed, target }) };
  if (typed === "expression.replace") {
    if (typeof row.source !== "string")
      return refused("request-shape", "expression.replace takes a source as TSX", "");
    return { ok: true, operation: Object.freeze({ kind: typed, target, source: row.source }) };
  }
  if (
    parent === undefined ||
    place === undefined ||
    (!anchored && place.kind !== "first" && place.kind !== "last") ||
    (anchored && sibling === undefined)
  ) {
    return refused(
      "request-shape",
      `jsx.move takes a parent and placement { kind: "first" | "last" } or { kind: "before" | "after", sibling }, each node ${named(kind)}`,
      "",
    );
  }
  return {
    ok: true,
    operation: Object.freeze({
      kind: "jsx.move" as const,
      target,
      parent,
      placement: Object.freeze(
        sibling === undefined
          ? { kind: place.kind as "first" | "last" }
          : { kind: place.kind as "before" | "after", sibling },
      ),
    }),
  };
}

/** Whether two node names are the same node: one handle with one occurrence, or one address. */
export function sameSourceTargetNfNodeV1(
  left: SourceTargetNfEditTargetV1,
  right: SourceTargetNfEditTargetV1,
): boolean {
  return typeof left === "string" || typeof right === "string"
    ? left === right
    : left.path === right.path &&
        left.id === right.id &&
        left.occurrence.length === right.occurrence.length &&
        left.occurrence.every((step, at) => step === right.occurrence[at]);
}

/**
 * Own an `nf-edit` as the coordinator receives it from a host caller and as both targets' save
 * plans retain it. The input is closed, in one of three forms, each node an NF node handle with
 * its occurrence. An element edit: `jsx.property.set`, `jsx.property.remove` and
 * `jsx.content.set` on one node handle. Every operation names the same element, so the guards
 * read on the basis hold for the whole edit: no operation changes where another's element renders.
 * A structural or value edit: exactly one `jsx.remove`,
 * `jsx.move` (its parent and sibling node handles too) or `expression.replace` (its `source` TSX);
 * a structural or value operation among others refuses as such before any target is compared. A
 * collection edit: exactly one `collection.field.add`,
 * with no `scope`, which is a property of a place. The forms never share an edit. The executor
 * owns each operation's rules. A malformed edit is a coded refusal, not a throw.
 */
export function ownSourceTargetNfEditV1(value: unknown): SourceTargetNfEditOwnedV1 {
  const refused = (
    reason: "request-shape" | "unsupported-operation",
    message: string,
    field: string,
    index?: number,
  ) => ({
    ok: false as const,
    diagnostic: Object.freeze({
      code: "KST_SOURCE_REQUEST_INVALID" as const,
      fault: "user" as const,
      message,
      repair: Object.freeze({
        id: "fix-source-request" as const,
        params: Object.freeze({
          component: "nf-edit",
          reason,
          field,
          ...(index === undefined ? {} : { index }),
        }),
      }),
    }),
  });
  const edit = closedRecord(value, ["operations"], ["scope"]);
  if (
    edit === undefined ||
    !Array.isArray(edit.operations) ||
    edit.operations.length === 0 ||
    (edit.scope !== undefined && edit.scope !== "all")
  ) {
    return refused(
      "request-shape",
      'An element edit is { operations, scope? } with at least one operation; scope is "all" or absent',
      "nfEdit",
    );
  }
  if (edit.operations.some((item) => asRecord(item)?.kind === "collection.field.add")) {
    if (edit.operations.length !== 1) {
      return refused(
        "request-shape",
        "An nf-edit is element operations on one node handle, or exactly one collection.field.add",
        "nfEdit.operations",
      );
    }
    if (edit.scope !== undefined)
      return refused(
        "request-shape",
        "scope belongs to an element edit; a collection.field.add takes none",
        "nfEdit.scope",
      );
    const row = closedRecord(edit.operations[0], ["kind", "module", "collection", "fields"]);
    const module = closedRecord(row?.module, ["kind", "path"]);
    if (
      row === undefined ||
      module === undefined ||
      module.kind !== "module" ||
      typeof module.path !== "string" ||
      typeof row.collection !== "string" ||
      row.collection === "" ||
      !Array.isArray(row.fields) ||
      row.fields.length === 0
    ) {
      return refused(
        "request-shape",
        'collection.field.add takes module { kind: "module", path }, a collection name and at least one field',
        "nfEdit.operations[0]",
        0,
      );
    }
    const fields: NfCollectionFieldV1[] = [];
    for (const [at, item] of row.fields.entries()) {
      const owned = ownSourceTargetCollectionFieldV1(item);
      if (owned === undefined) {
        return refused(
          "request-shape",
          "A new field is { name, type, ... }: its name beside the members of its collection() descriptor, as JSON",
          `nfEdit.operations[0].fields[${at}]`,
          0,
        );
      }
      fields.push(owned);
    }
    return {
      ok: true,
      edit: Object.freeze({
        operations: Object.freeze([
          Object.freeze({
            kind: "collection.field.add" as const,
            module: Object.freeze({ kind: "module" as const, path: module.path }),
            collection: row.collection,
            fields: Object.freeze(fields),
          }),
        ]),
      }),
    };
  }
  // A structural or value operation is alone in its edit: checked first, so an edit removing one element and setting another's text refuses for that.
  if (edit.operations.length > 1) {
    const sole = edit.operations.findIndex((item) =>
      SOLE_NF_EDIT_OPERATIONS.has(asRecord(item)?.kind as string),
    );
    if (sole >= 0) {
      return refused(
        "request-shape",
        `jsx.remove, jsx.move and expression.replace are each their edit's only operation; operation ${sole} is ` +
          `${asRecord(edit.operations[sole])!.kind as string} among ${edit.operations.length}, so give it as its own edit`,
        "nfEdit.operations",
      );
    }
  }
  const operations: SourceTargetNfNodeOperationV1[] = [];
  for (const [index, item] of edit.operations.entries()) {
    const at = `nfEdit.operations[${index}]`;
    const owned = ownSourceTargetNfNodeOperationV1(item, { addresses: false });
    if (!owned.ok) {
      const kind = asRecord(item)?.kind ?? "this operation";
      const message =
        owned.reason === "unsupported-operation"
          ? "An nf-edit takes jsx.property.set, jsx.property.remove and jsx.content.set on one element; one jsx.remove, " +
            `jsx.move or expression.replace; or one collection.field.add, not ${typeof kind === "string" ? kind : JSON.stringify(kind)}`
          : owned.message;
      return refused(
        owned.reason,
        message,
        owned.field === "" ? at : `${at}.${owned.field}`,
        index,
      );
    }
    const operation = owned.operation as SourceTargetNfNodeOperationV1;
    if (
      operations[0] !== undefined &&
      !sameSourceTargetNfNodeV1(operations[0].target, operation.target)
    ) {
      return refused(
        "request-shape",
        "An element edit changes one element: every operation names the same node handle",
        `${at}.target`,
        index,
      );
    }
    operations.push(operation);
  }
  return {
    ok: true,
    edit: Object.freeze({
      operations: Object.freeze(operations),
      ...(edit.scope === "all" ? { scope: "all" as const } : {}),
    }),
  };
}

/**
 * A new collection field `{name, type, ...}`: a string name beside the members of its `collection()`
 * descriptor, `type` a string, as an owned, frozen JSON object; undefined when malformed. The
 * descriptor rules are the collection decoder's.
 */
export function ownSourceTargetCollectionFieldV1(item: unknown): NfCollectionFieldV1 | undefined {
  const snapshot = snapshotJsonValue(item);
  // A list has neither member.
  const field =
    snapshot.ok && snapshot.value !== null && typeof snapshot.value === "object"
      ? (snapshot.value as Readonly<Record<string, unknown>>)
      : undefined;
  if (typeof field?.name !== "string" || typeof field.type !== "string") return undefined;
  return field as NfCollectionFieldV1;
}
/** A created template instance: its id, the parent and declared child names with each child's key, and slot coverage. */
export interface SourceTargetTemplateFillOutcomeV1 {
  readonly instance: string;
  readonly name: string;
  readonly covered: boolean;
  readonly declared: readonly {
    readonly slot: string;
    readonly name: string;
    readonly key: string;
  }[];
  /** A route page: whether its link was added to an enclosing layout's AppNav menu. */
  readonly link?: "added" | "listed" | "absent";
  /** An `existing-module` placement whose component no JSX tag or value reference in that module names. */
  readonly unrendered?: true;
  /** Paths skipped by initial live preparation; durable replay may check them again. */
  readonly skippedChecks?: {
    readonly normalization: readonly string[];
    readonly moduleTypeChecks: readonly string[];
  };
}
/**
 * A created assembly: its record's id, module, blueprint and parameters,
 * and every part, each created part with its template-instance id, then each borrowed collection
 * part with its collection. No part stands for the result; `covered` covers every created part.
 */
export interface SourceTargetAssemblyOutcomeV1 {
  readonly covered: boolean;
  readonly skippedChecks?: {
    readonly normalization: readonly string[];
    readonly moduleTypeChecks: readonly string[];
  };
  readonly assembly: {
    readonly id: string;
    readonly path: string;
    readonly blueprint: { readonly name: string; readonly version: string };
    readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
  };
  readonly parts: readonly SourceTargetBlueprintPartOutcomeV1[];
}
export type SourceTargetTemplateOutcomeV1 =
  | SourceTargetTemplateFillOutcomeV1
  | SourceTargetAssemblyOutcomeV1;
/** One part of a created assembly: a created part, or a collection part that borrowed an existing collection. */
export type SourceTargetBlueprintPartOutcomeV1 =
  | {
      readonly part: string;
      readonly instance: string;
      readonly name: string;
      readonly declared: readonly {
        readonly slot: string;
        readonly name: string;
        readonly key: string;
      }[];
      readonly link?: "added" | "listed" | "absent";
    }
  | { readonly part: string; readonly state: "borrowed"; readonly collection: string };

export const SOURCE_TARGET_SCHEMA_V1 = Object.freeze({
  oneOf: [
    {
      type: "object",
      properties: { kind: { const: "project" } },
      required: ["kind"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { const: "program" },
        programId: { type: "string", pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$", maxLength: 64 },
      },
      required: ["kind", "programId"],
      additionalProperties: false,
    },
  ],
});
/** A mutation request's target: a named target, or the unnamed target of an ephemeral create. */
export const SOURCE_TARGET_REQUEST_SCHEMA_V1 = Object.freeze({
  oneOf: [
    ...SOURCE_TARGET_SCHEMA_V1.oneOf,
    {
      type: "object",
      properties: {
        kind: { const: "program" },
        name: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description: fieldText("program-mount-name"),
        },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  ],
});

function exact(value: unknown, fields: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new TypeError(`${at} must be an ordinary record`);
  if (
    Reflect.ownKeys(value).length !== fields.length ||
    Reflect.ownKeys(value).some((key) => typeof key !== "string" || !fields.includes(key)) ||
    fields.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new TypeError(`${at} has missing or extra fields`);
  }
  return value as Record<string, unknown>;
}

export function ownSourceTargetV1(value: unknown): SourceTargetV1 {
  const kind =
    value !== null && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;
  if (kind === "project") {
    exact(value, ["kind"], "source target");
    return Object.freeze({ kind });
  }
  const row = exact(value, ["kind", "programId"], "source target");
  if (
    row.kind !== "program" ||
    typeof row.programId !== "string" ||
    row.programId.length > 64 ||
    !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(row.programId)
  )
    throw new TypeError("source target programId is invalid");
  return Object.freeze({ kind: "program", programId: row.programId });
}

/** Own a mutation request's target; only a program target may omit its Program ID. */
export function ownSourceTargetRequestV1(value: unknown): SourceTargetRequestV1 {
  const row =
    value !== null && typeof value === "object" ? (value as { kind?: unknown }) : undefined;
  if (row?.kind === "program" && !Object.hasOwn(row, "programId")) {
    const named = Object.hasOwn(row, "name");
    const owned = exact(value, named ? ["kind", "name"] : ["kind"], "source target");
    if (
      named &&
      (typeof owned.name !== "string" ||
        owned.name.length === 0 ||
        new TextEncoder().encode(owned.name).byteLength > 128)
    ) {
      throw new TypeError(
        "source target name must be a non-empty string of at most 128 UTF-8 bytes",
      );
    }
    return Object.freeze({
      kind: "program",
      ...(named ? { name: owned.name as string } : {}),
    });
  }
  return ownSourceTargetV1(value);
}

const PROGRAM_ROOT = "karst-programs/";
const PROGRAM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const SLUG_ROOT = "the slug of the edit's one karst-programs/<slug>/ root";

/**
 * An unnamed create's root slug: every path the edit authors lies under one
 * `karst-programs/<slug>/` root whose slug is a valid Program ID; anything else refuses KST_PROGRAM_SOURCE_INVALID.
 * A durable create's Program ID is the slug; an ephemeral create's is minted from it.
 */
export function unnamedCreateRootSlugV1(paths: readonly string[]): string {
  const refusal = (message: string, params: Record<string, unknown>) =>
    Object.assign(new Error(message), {
      code: "KST_PROGRAM_SOURCE_INVALID",
      fault: "user" as const,
      repair: { id: "fix-program-paths", params },
    });
  const slugOf = (path: string) =>
    path.startsWith(PROGRAM_ROOT) && path.indexOf("/", PROGRAM_ROOT.length) > PROGRAM_ROOT.length
      ? path.slice(PROGRAM_ROOT.length, path.indexOf("/", PROGRAM_ROOT.length))
      : undefined;
  if (paths.length === 0)
    throw refusal("An unnamed create authors source under one karst-programs/<slug>/ root", {
      reason: "invalid-path",
      path: null,
    });
  const slug = slugOf(paths[0]!);
  const outside = paths.find((path) => slug === undefined || slugOf(path) !== slug);
  if (outside !== undefined) {
    throw refusal(
      `An unnamed create names every path under one karst-programs/<slug>/ root; ${outside} is outside ` +
        (slug === undefined ? "any program root" : `karst-programs/${slug}/`),
      { reason: "outside-program", path: outside },
    );
  }
  if (slug!.length > 64 || !PROGRAM_ID.test(slug!)) {
    throw refusal(
      `karst-programs/${slug!}/ does not name a valid program root: its slug must be a lowercase kebab-case Program ID`,
      { reason: "invalid-path", path: null },
    );
  }
  return slug!;
}

/**
 * Own a basis for `target`. Create intent selects `persistence`; explicit `"durable"` owns as its
 * canonical omission. An unnamed target requires an ephemeral create: the tool surface names an
 * unnamed durable create from its root slug before its basis is owned. A host-minted target may
 * carry an ephemeral create; callers use `ownCallerSourceTargetBasisV1`, which refuses one.
 */
export function ownSourceTargetBasisV1(
  value: unknown,
  target: SourceTargetRequestV1,
): SourceTargetBasisV1 {
  if (target.kind === "project") {
    const row = exact(value, ["kind", "snapshot"], "project source basis");
    if (row.kind !== "project") throw new TypeError("source basis belongs to another target kind");
    return Object.freeze({
      kind: "project",
      snapshot: decodeProjectSnapshotV3(encodeProjectSnapshotV3(row.snapshot as ProjectSnapshotV3)),
    });
  }
  const persistence =
    value !== null && typeof value === "object" && Object.hasOwn(value, "persistence");
  if (persistence && (value as { intent?: unknown }).intent !== "create") {
    throw new TypeError(
      "Program update cannot change persistence; save_program makes an ephemeral program durable",
    );
  }
  const row = exact(
    value,
    persistence ? ["kind", "intent", "head", "persistence"] : ["kind", "intent", "head"],
    "Program source basis",
  );
  if (row.kind !== "program") throw new TypeError("source basis belongs to another target kind");
  if (persistence && row.persistence !== "ephemeral" && row.persistence !== "durable") {
    throw new TypeError("Program create persistence must be ephemeral or durable");
  }
  const ephemeral = row.persistence === "ephemeral";
  if (target.programId === undefined && !(ephemeral && row.intent === "create")) {
    if (row.intent !== "create")
      throw new TypeError(
        "target.programId is missing. An update names the program it edits by its Program ID",
      );
    throw new TypeError(
      target.name === undefined
        ? `target.programId is missing. Only a source edit (apply_patch, source_edit) creates a program without one: its Program ID is ${SLUG_ROOT}`
        : 'target.name is a mount name and needs the ephemeral create basis (persistence "ephemeral"). A durable create omits name: ' +
            `its Program ID is target.programId or, without one, ${SLUG_ROOT}`,
    );
  }
  if (row.intent === "create" && row.head === null) {
    return Object.freeze({
      kind: "program",
      intent: "create",
      head: null,
      ...(ephemeral ? { persistence: "ephemeral" as const } : {}),
    });
  }
  if (
    row.intent !== "update" ||
    typeof row.head !== "string" ||
    !/^mpr1_b3:[0-9a-f]{32}$/u.test(row.head)
  ) {
    throw new TypeError(
      "Program update requires its exact settled head; creation requires a null head",
    );
  }
  return Object.freeze({
    kind: "program",
    intent: "update",
    head: row.head as `mpr1_b3:${string}`,
  });
}

/**
 * Own a caller's explicit mutation basis. Ephemeral Program IDs are always host-minted, so an
 * ephemeral create that names one refuses KST_PROGRAM_PERSISTENCE_REFUSED `caller-named-id`.
 */
export function ownCallerSourceTargetBasisV1(
  value: unknown,
  target: SourceTargetRequestV1,
): SourceTargetBasisV1 {
  const basis = ownSourceTargetBasisV1(value, target);
  if (
    target.kind === "program" &&
    target.programId !== undefined &&
    basis.kind === "program" &&
    basis.intent === "create" &&
    basis.persistence === "ephemeral"
  ) {
    throw Object.assign(
      new Error(
        `An ephemeral program's ID is minted by the host; omit programId ${JSON.stringify(target.programId)} ` +
          "from the target, or create the program durably",
      ),
      {
        code: "KST_PROGRAM_PERSISTENCE_REFUSED",
        fault: "user",
        repair: {
          id: "choose-program-persistence",
          params: {
            reason: "caller-named-id",
            programId: target.programId,
            requested: "ephemeral",
            actual: null,
          },
        },
      },
    );
  }
  return basis;
}

// ---------------------------------------------------------------------------
// Templates

/** A `karst/templates` export, or an exported template declaration of an application module. */
export type SourceTargetTemplateRefV1 =
  | Readonly<{ library: string }>
  | Readonly<{ project: Readonly<{ path: string; export: string }> }>;

/**
 * One fill as the agent writes it: the closed fill kinds, an expression as TSX text, a child by
 * reference. `R` is a reference form a caller admits in place of a fill (an `application_write`
 * entry's `{ref}`); none by default.
 */
export type SourceTargetTemplateFillValueV1<R = never> =
  | Readonly<{ kind: "literal"; value: TemplateLiteralJsonV1 }>
  | Readonly<{ kind: "field-path"; path: readonly string[]; binding?: string }>
  | Readonly<{ kind: "scope-binding"; name: string }>
  | Readonly<{ kind: "external-reference"; module: string; export: string }>
  | Readonly<{ kind: "expression"; source: string }>
  | Readonly<{
      kind: "child-template";
      key?: string;
      template: SourceTargetTemplateRefV1;
      fills: SourceTargetTemplateFillsV1<R>;
    }>
  | Readonly<{
      kind: "child-list";
      items: readonly {
        readonly key?: string;
        readonly template: SourceTargetTemplateRefV1;
        readonly fills: SourceTargetTemplateFillsV1<R>;
      }[];
    }>
  | R;
export type SourceTargetTemplateFillsV1<R = never> = Readonly<
  Record<string, SourceTargetTemplateFillValueV1<R>>
>;
/**
 * An update's fills, merged over the recorded ones: an omitted slot keeps its value and `null`
 * clears it, in a kept child as at the top level.
 */
export type SourceTargetUpdateFillsV1<R = never> = SourceTargetTemplateFillsV1<R | null>;
/**
 * Owns a reference where a caller admits one: called with the record found where a fill, a JSX
 * placement's parent or an existing-module placement's module goes, when that record has its own
 * `ref` field. It returns the owned reference or throws its own refusal.
 */
export type SourceTargetRefOwnerV1<R> = (value: Readonly<Record<string, unknown>>, at: string) => R;
export type TemplateLiteralJsonV1 =
  | null
  | boolean
  | number
  | string
  | readonly TemplateLiteralJsonV1[]
  | { readonly [key: string]: TemplateLiteralJsonV1 };

/** A module by its canonical project module path. */
export type SourceTargetModuleRefV1 = Readonly<{ kind: "module"; path: string }>;
/** A component: a function declaration of `path` named `name`. */
export type SourceTargetComponentRefV1 = Readonly<{
  kind: "component";
  path: string;
  name: string;
}>;
/** A module-scope declaration, or a declaration in the body of `component`. */
export type SourceTargetDeclarationRefV1 =
  | Readonly<{ kind: "declaration"; scope: "module"; path: string; name: string }>
  | Readonly<{
      kind: "declaration";
      scope: "component";
      path: string;
      component: string;
      name: string;
    }>;
/** Where a declaration lands in an existing module: at its start, or before or after a declaration, component or authored-site address. */
export type SourceTargetDeclarationPlacementV1 =
  | Readonly<{ kind: "start" }>
  | Readonly<{
      kind: "before" | "after";
      target: SourceTargetDeclarationRefV1 | SourceTargetComponentRefV1 | AuthoredSiteAddress;
    }>;
/** Where a fill renders among its JSX parent's children: first, last, or beside the sibling element an address names. */
export type SourceTargetTemplateJsxPlacementV1 =
  | Readonly<{ kind: "first" | "last" }>
  | Readonly<{ kind: "before" | "after"; sibling: AuthoredSiteAddress }>;
/**
 * Where a fill lands: a route page, a new module, an existing module (its `ModuleRef` and where in
 * it), or rendered inside JSX (a parent component or element, and where among its children).
 * Addresses are decoded authored-site addresses, as `application_read` serves them. A JSX parent
 * may also be a component's declaration node id, which the adapter resolves to a ComponentRef
 * against the basis (`templatePlacement`). `R` may stand for the module or the JSX parent.
 */
export type SourceTargetTemplatePlacementV1<R = never> =
  /** `path` is the page's module; under file pages a create may leave it out for the route file its route path implies. */
  | Readonly<{ kind: "route"; path?: string; routePath?: string; parent?: SourceRouteRefV1 }>
  | Readonly<{ kind: "new-module"; path: string }>
  | Readonly<{
      kind: "existing-module";
      module: SourceTargetModuleRefV1 | R;
      placement: SourceTargetDeclarationPlacementV1;
    }>
  | Readonly<{
      kind: "jsx";
      parent: SourceTargetComponentRefV1 | AuthoredSiteAddress | ApplicationDeclarationIdV1 | R;
      placement: SourceTargetTemplateJsxPlacementV1;
    }>;

export interface SourceTargetTemplateFillRequestV1<R = never> {
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetTemplateFillsV1<R>;
  readonly placement: SourceTargetTemplatePlacementV1<R>;
  readonly name?: string;
}
/**
 * A library blueprint create: parameter values by name, and placements by
 * part key, required for component parts.
 */
export interface SourceTargetBlueprintFillRequestV1<R = never> {
  readonly blueprint: string;
  readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
  readonly placements?: Readonly<Record<string, SourceTargetTemplatePlacementV1<R>>>;
}
/** One create: a template fill (`instance.create`) or a blueprint (`assembly.create`); a host create set holds either. */
export type SourceTargetTemplateSetEntryV1 =
  | SourceTargetTemplateFillRequestV1
  | SourceTargetBlueprintFillRequestV1;
export type SourceTargetTemplateQueryV1 =
  | Readonly<{ kind: "list" }>
  | Readonly<{
      kind: "read";
      template: SourceTargetTemplateRefV1;
      fills: SourceTargetTemplateFillsV1;
    }>
  /** A library blueprint's parameters, parts and targets under partial `params`. */
  | Readonly<{
      kind: "read-blueprint";
      blueprint: string;
      params: Readonly<Record<string, TemplateLiteralJsonV1>>;
    }>
  /**
   * A library recipe's parameters at the accepted head; with `params`, also the entries it expands
   * to and their recipe keys. Project targets only.
   */
  | Readonly<{
      kind: "read-recipe";
      recipe: string;
      params?: Readonly<Record<string, TemplateLiteralJsonV1>>;
    }>;

/**
 * `template_search` / `template_read` domain results, beside the observation envelope. A project's
 * list also names the library recipes.
 */
export type SourceTargetTemplateResultV1 =
  | Readonly<{
      kind: "listed";
      templates: readonly unknown[];
      blueprints: readonly unknown[];
      recipes?: readonly unknown[];
      diagnostics: readonly GateDiagnostic[];
    }>
  | Readonly<{
      kind: "blueprint";
      blueprint: string;
      description: string;
      params: readonly unknown[];
      parts: readonly unknown[];
      targets: readonly ("project" | "program")[];
      diagnostics: readonly GateDiagnostic[];
    }>
  /** `entries` (the `application_write` entries, in order) and `keys` (each entry's recipe key by its index) only for a read with valid `params`. */
  | Readonly<{
      kind: "recipe";
      recipe: string;
      description: string;
      area: Readonly<{ create: string }> | Readonly<{ of: string }>;
      params: readonly unknown[];
      entries?: readonly unknown[];
      keys?: Readonly<Record<string, string>>;
      diagnostics: readonly GateDiagnostic[];
    }>
  | Readonly<{
      kind: "read";
      template: SourceTargetTemplateRefV1;
      description: string | null;
      slots: readonly unknown[];
      collection?:
        | Readonly<{ name: string }>
        | Readonly<{ nameSlot: string; default?: string; titleSlot?: string }>;
      page?: Readonly<{ kind: "collection" | "record" | "layout" }>;
      diagnostics: readonly GateDiagnostic[];
    }>
  | Readonly<{ kind: "refused"; diagnostics: readonly GateDiagnostic[] }>;

const SLOT_ID = /^[^/[\]]+$/u;
function record(value: unknown, at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new TypeError(`${at} must be an ordinary record`);
  return value as Record<string, unknown>;
}
function nonEmpty(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be a non-empty string`);
  return value;
}
function json(value: unknown, at: string, depth = 0): TemplateLiteralJsonV1 {
  if (depth > 32) throw new TypeError(`${at} is nested too deeply`);
  if (value === null || typeof value === "boolean") return value;
  // A literal string lands in source as written (JSX text keeps control characters raw).
  if (typeof value === "string") {
    const found = sourceControlCharacterV1(value);
    if (found !== undefined) throw new TypeError(sourceControlCharacterMessageV1(at, found));
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${at} must be a finite number`);
    return value;
  }
  if (Array.isArray(value))
    return Object.freeze(value.map((item, index) => json(item, `${at}[${index}]`, depth + 1)));
  const row = record(value, at);
  return Object.freeze(
    Object.fromEntries(
      Object.entries(row).map(([key, item]) => {
        if (key === "__proto__") throw new TypeError(`${at} may not set __proto__`);
        return [key, json(item, `${at}.${key}`, depth + 1)];
      }),
    ),
  );
}

export function ownSourceTargetTemplateRefV1(
  value: unknown,
  at = "template",
): SourceTargetTemplateRefV1 {
  const row = record(value, at);
  if (Object.hasOwn(row, "library")) {
    exact(row, ["library"], at);
    return Object.freeze({ library: nonEmpty(row.library, `${at}.library`) });
  }
  const project = record(exact(row, ["project"], at).project, `${at}.project`);
  exact(project, ["path", "export"], `${at}.project`);
  return Object.freeze({
    project: Object.freeze({
      path: nonEmpty(project.path, `${at}.project.path`),
      export: nonEmpty(project.export, `${at}.project.export`),
    }),
  });
}

function childKey(value: unknown, at: string): string {
  if (typeof value !== "string" || !/^c:[a-z0-9]+$/u.test(value))
    throw new TypeError(`${at}.key must be c: followed by lowercase letters or digits`);
  return value;
}

function ownFillValue<R>(
  value: unknown,
  at: string,
  depth: number,
  ref?: SourceTargetRefOwnerV1<R>,
  clears = false,
): SourceTargetTemplateFillValueV1<R> {
  const row = record(value, at);
  if (ref !== undefined && Object.hasOwn(row, "ref")) return ref(row, at);
  switch (row.kind) {
    case "literal":
      exact(row, ["kind", "value"], at);
      return Object.freeze({ kind: "literal", value: json(row.value, `${at}.value`) });
    case "field-path": {
      exact(
        row,
        Object.hasOwn(row, "binding") ? ["kind", "path", "binding"] : ["kind", "path"],
        at,
      );
      if (!Array.isArray(row.path) || row.path.length === 0)
        throw new TypeError(`${at}.path must be a non-empty array of field names`);
      const path = Object.freeze(
        row.path.map((segment, index) => nonEmpty(segment, `${at}.path[${index}]`)),
      );
      return Object.freeze({
        kind: "field-path",
        path,
        ...(Object.hasOwn(row, "binding")
          ? { binding: nonEmpty(row.binding, `${at}.binding`) }
          : {}),
      });
    }
    case "scope-binding":
      exact(row, ["kind", "name"], at);
      return Object.freeze({ kind: "scope-binding", name: nonEmpty(row.name, `${at}.name`) });
    case "external-reference":
      exact(row, ["kind", "module", "export"], at);
      return Object.freeze({
        kind: "external-reference",
        module: nonEmpty(row.module, `${at}.module`),
        export: nonEmpty(row.export, `${at}.export`),
      });
    case "expression": {
      exact(row, ["kind", "source"], at);
      const source = nonEmpty(row.source, `${at}.source`);
      const found = sourceControlCharacterV1(source);
      if (found !== undefined)
        throw new TypeError(sourceControlCharacterMessageV1(`${at}.source`, found));
      return Object.freeze({ kind: "expression", source });
    }
    case "child-template":
      exact(row, ["kind", "template", "fills", ...(Object.hasOwn(row, "key") ? ["key"] : [])], at);
      return Object.freeze({
        kind: "child-template",
        ...(Object.hasOwn(row, "key") ? { key: childKey(row.key, at) } : {}),
        template: ownSourceTargetTemplateRefV1(row.template, `${at}.template`),
        fills: ownFills(row.fills, `${at}.fills`, depth + 1, ref, clears),
      });
    case "child-list": {
      exact(row, ["kind", "items"], at);
      if (!Array.isArray(row.items)) throw new TypeError(`${at}.items must be an array`);
      return Object.freeze({
        kind: "child-list",
        items: Object.freeze(
          row.items.map((item, index) => {
            const childAt = `${at}.items[${index}]`;
            const fields = record(item, childAt);
            const child = exact(
              fields,
              ["template", "fills", ...(Object.hasOwn(fields, "key") ? ["key"] : [])],
              childAt,
            );
            return Object.freeze({
              ...(Object.hasOwn(child, "key") ? { key: childKey(child.key, childAt) } : {}),
              template: ownSourceTargetTemplateRefV1(child.template, `${childAt}.template`),
              fills: ownFills(child.fills, `${childAt}.fills`, depth + 1, ref, clears),
            });
          }),
        ),
      });
    }
    default:
      throw new TypeError(
        `${at}.kind must be literal, field-path, scope-binding, external-reference, expression, child-template or child-list` +
          (ref === undefined ? "" : ", or the fill a reference {ref}"),
      );
  }
}
/** A malformed catalog fill with its exact request path and actionable expected shape (KST_SOURCE_REQUEST_INVALID). */
export class CatalogFillShapeError extends TypeError {
  constructor(
    readonly field: string,
    readonly expected: string,
    message: string,
  ) {
    super(message);
  }
}

function ownFills<R>(
  value: unknown,
  at: string,
  depth: number,
  ref?: SourceTargetRefOwnerV1<R>,
  /** An update's fills: `null` clears a slot, at any depth (`R` then includes `null`). */
  clears = false,
): SourceTargetTemplateFillsV1<R> {
  if (depth > 8) throw new TypeError(`${at} nests child templates too deeply`);
  const row = record(value, at);
  if (typeof row.kind === "string") {
    const expected = 'a slot map, for example {"fields":{"kind":"literal","value":[]}}';
    throw new CatalogFillShapeError(
      at,
      expected,
      `${at} must be a slot map; received a ${JSON.stringify(row.kind)} fill value. Use ${expected}`,
    );
  }
  const out: Record<string, SourceTargetTemplateFillValueV1<R>> = Object.create(null) as Record<
    string,
    SourceTargetTemplateFillValueV1<R>
  >;
  for (const [slot, item] of Object.entries(row)) {
    if (!SLOT_ID.test(slot))
      throw new CatalogFillShapeError(
        `${at}[${JSON.stringify(slot)}]`,
        "a top-level slot name; put descendant slots inside the child's fills map, keeping its recorded key",
        `${at} has an invalid slot id ${JSON.stringify(slot)}; nest descendant slots inside the child's fills map and keep its recorded key`,
      );
    out[slot] =
      clears && item === null
        ? (null as R)
        : ownFillValue(item, `${at}.${slot}`, depth, ref, clears);
  }
  return Object.freeze({ ...out });
}
/** Own a fill map; with `ref`, a fill at any depth may be a reference that `ref` owns. */
export function ownSourceTargetTemplateFillsV1(
  value: unknown,
  at?: string,
): SourceTargetTemplateFillsV1;
export function ownSourceTargetTemplateFillsV1<R>(
  value: unknown,
  at: string,
  ref: SourceTargetRefOwnerV1<R>,
): SourceTargetTemplateFillsV1<R>;
export function ownSourceTargetTemplateFillsV1<R>(
  value: unknown,
  at = "fills",
  ref?: SourceTargetRefOwnerV1<R>,
): SourceTargetTemplateFillsV1<R> {
  return ownFills(value, at, 0, ref);
}

/** Blueprint parameter values by name; their kinds are checked against the blueprint (KST_BLUEPRINT_PARAM_INVALID). */
export function ownSourceTargetBlueprintParamsV1(
  value: unknown,
  at = "params",
): Readonly<Record<string, TemplateLiteralJsonV1>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(record(value, at)).map(([name, item]) => {
        if (name === "__proto__") throw new TypeError(`${at} may not set __proto__`);
        return [name, json(item, `${at}.${name}`)];
      }),
    ),
  );
}

/** Placements by part key; with `ref`, each as `ownSourceTargetTemplatePlacementV1` admits references. */
export function ownSourceTargetBlueprintPlacementsV1<R>(
  value: unknown,
  at: string,
  ref: SourceTargetRefOwnerV1<R>,
  base?: string,
): Readonly<Record<string, SourceTargetTemplatePlacementV1<R>>>;
export function ownSourceTargetBlueprintPlacementsV1<R>(
  value: unknown,
  at = "placements",
  ref?: SourceTargetRefOwnerV1<R>,
  base?: string,
): Readonly<Record<string, SourceTargetTemplatePlacementV1<R>>> {
  return ownBlueprintPlacements(value, at, ref, base);
}
function ownBlueprintPlacements<R>(
  value: unknown,
  at: string,
  ref?: SourceTargetRefOwnerV1<R>,
  base?: string,
): Readonly<Record<string, SourceTargetTemplatePlacementV1<R>>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(record(value, at)).map(([part, placement]) => {
        if (part === "__proto__") throw new TypeError(`${at} may not set __proto__`);
        return [part, ownPlacement(placement, `${at}.${part}`, ref, base)];
      }),
    ),
  );
}

/** `at` as an ordinary record with exactly the `required` fields, naming the first unknown or missing one. */
function placementRecord(
  value: unknown,
  required: readonly string[],
  at: string,
): Record<string, unknown> {
  const row = record(value, at);
  const unknown = Reflect.ownKeys(row).find(
    (key) => typeof key !== "string" || !required.includes(key),
  );
  if (unknown !== undefined) throw new TypeError(`${at} has unknown field ${String(unknown)}`);
  const missing = required.find((key) => !Object.hasOwn(row, key));
  if (missing !== undefined) throw new TypeError(`${at} is missing required field ${missing}`);
  return row;
}
function placementModulePath(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError(`${at} must be nonempty text`);
  if (!isCanonicalProjectModulePath(value))
    throw new TypeError(`${at} must be a canonical project module path`);
  return value;
}
function placementBindingName(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError(`${at} must be nonempty text`);
  if (!isBindingNameAtom(value)) throw new TypeError(`${at} must be a legal authored binding name`);
  return value;
}
/**
 * An authored-site address in its served handle spelling, a short handle joined to `base`, or its
 * object form, its module path canonical.
 */
function placementAddress(
  value: unknown,
  at: string,
  base: string | undefined,
): AuthoredSiteAddress {
  let address: AuthoredSiteAddress;
  try {
    address =
      typeof value === "string"
        ? parseAuthoredSiteHandle(joinedAddress(value, base, at))
        : validateAuthoredSiteAddress(value);
  } catch (error) {
    if (!(error instanceof AuthoredSiteRosterError) || error.reason !== "malformed-address")
      throw error;
    throw new TypeError(
      typeof value !== "string"
        ? `${at} must be a canonical authored site address`
        : /^[^#:]+$/u.test(value)
          ? `${at} ${JSON.stringify(value)} is a site id, not an address; send the row's short handle`
          : `${at} must be a short handle as a read printed it, or a handle rosterId:modulePath[#declaration]:siteId`,
    );
  }
  const container = address.ref.container;
  if (container.kind === "module")
    placementModulePath(container.modulePath, `${at}.ref.container.modulePath`);
  else
    placementModulePath(
      container.declaration.modulePath,
      `${at}.ref.container.declaration.modulePath`,
    );
  return address;
}
function placementComponentRef(value: unknown, at: string): SourceTargetComponentRefV1 {
  const row = placementRecord(value, ["kind", "path", "name"], at);
  return Object.freeze({
    kind: "component",
    path: placementModulePath(row.path, `${at}.path`),
    name: placementBindingName(row.name, `${at}.name`),
  });
}
function placementDeclarationRef(value: unknown, at: string): SourceTargetDeclarationRefV1 {
  const scope = record(value, at).scope;
  if (scope === "module") {
    const row = placementRecord(value, ["kind", "scope", "path", "name"], at);
    return Object.freeze({
      kind: "declaration",
      scope,
      path: placementModulePath(row.path, `${at}.path`),
      name: placementBindingName(row.name, `${at}.name`),
    });
  }
  if (scope !== "component") throw new TypeError(`${at}.scope must be module or component`);
  const row = placementRecord(value, ["kind", "scope", "path", "component", "name"], at);
  return Object.freeze({
    kind: "declaration",
    scope,
    path: placementModulePath(row.path, `${at}.path`),
    component: placementBindingName(row.component, `${at}.component`),
    name: placementBindingName(row.name, `${at}.name`),
  });
}
/** A placement node: an address (a string, or an object without `kind`), or a ComponentRef, or with `declarations` also a declaration ref. */
function placementNode(
  value: unknown,
  at: string,
  declarations: boolean,
  base: string | undefined,
): SourceTargetComponentRefV1 | SourceTargetDeclarationRefV1 | AuthoredSiteAddress {
  if (typeof value === "string") return placementAddress(value, at, base);
  const row = record(value, at);
  if (!Object.hasOwn(row, "kind")) return placementAddress(row, at, base);
  if (row.kind === "component") return placementComponentRef(row, at);
  if (row.kind === "declaration" && declarations) return placementDeclarationRef(row, at);
  throw new TypeError(
    `${at} must be ${declarations ? "a declaration ref, " : ""}a ComponentRef {kind:"component",path,name} or an address from application_read`,
  );
}
/** A JSX parent named by a component's declaration node id, kept as written. */
function jsxParentDeclarationId(value: string, at: string): ApplicationDeclarationIdV1 {
  if (parseApplicationDeclarationIdV1(value) === undefined)
    throw new TypeError(
      `${at} must be a declaration node id decl:<module stem>#<name> as application_read gives it`,
    );
  return value as ApplicationDeclarationIdV1;
}
function declarationPlacement(
  value: unknown,
  at: string,
  base: string | undefined,
): SourceTargetDeclarationPlacementV1 {
  const kind = record(value, at).kind;
  if (kind === "start") {
    placementRecord(value, ["kind"], at);
    return Object.freeze({ kind });
  }
  if (kind !== "before" && kind !== "after")
    throw new TypeError(`${at}.kind must be start, before or after`);
  const row = placementRecord(value, ["kind", "target"], at);
  return Object.freeze({ kind, target: placementNode(row.target, `${at}.target`, true, base) });
}
function jsxPlacement(
  value: unknown,
  at: string,
  base: string | undefined,
): SourceTargetTemplateJsxPlacementV1 {
  const kind = record(value, at).kind;
  if (kind === "first" || kind === "last") {
    placementRecord(value, ["kind"], at);
    return Object.freeze({ kind });
  }
  if (kind !== "before" && kind !== "after")
    throw new TypeError(`${at}.kind must be first, last, before or after`);
  const sibling = placementRecord(value, ["kind", "sibling"], at).sibling;
  if (typeof sibling !== "string" && Object.hasOwn(record(sibling, `${at}.sibling`), "kind")) {
    throw new TypeError(`${at}.sibling must be an element address from application_read`);
  }
  return Object.freeze({ kind, sibling: placementAddress(sibling, `${at}.sibling`, base) });
}

/** An entry reference `{ref, key?, part?}`; a site address `{rosterId, ref}` also has a `ref` and is not one. */
const isRefRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.hasOwn(value, "ref") &&
  !Object.hasOwn(value, "rosterId");

function ownPlacement<R>(
  value: unknown,
  at: string,
  ref?: SourceTargetRefOwnerV1<R>,
  base?: string,
): SourceTargetTemplatePlacementV1<R> {
  const row = record(value, at);
  switch (row.kind) {
    case "route": {
      exact(
        row,
        [
          "kind",
          ...(Object.hasOwn(row, "path") ? ["path"] : []),
          ...(Object.hasOwn(row, "routePath") ? ["routePath"] : []),
          ...(Object.hasOwn(row, "parent") ? ["parent"] : []),
        ],
        at,
      );
      const path = row.path === undefined ? undefined : placementModulePath(row.path, `${at}.path`);
      if (
        row.routePath !== undefined &&
        (typeof row.routePath !== "string" ||
          row.routePath.length === 0 ||
          /[?#\s]/u.test(row.routePath))
      )
        throw new TypeError(`${at}.routePath must be a nonempty static URL path`);
      return Object.freeze({
        kind: "route",
        ...(path === undefined ? {} : { path }),
        ...(row.routePath === undefined ? {} : { routePath: row.routePath as string }),
        ...(row.parent === undefined
          ? {}
          : { parent: ownSourceRouteRefV1(row.parent, `${at}.parent`) }),
      });
    }
    case "new-module": {
      exact(row, ["kind", "path"], at);
      return Object.freeze({
        kind: "new-module",
        path: placementModulePath(row.path, `${at}.path`),
      });
    }
    case "existing-module": {
      exact(row, ["kind", "module", "placement"], at);
      const referenced =
        ref !== undefined && isRefRecord(row.module) ? ref(row.module, `${at}.module`) : undefined;
      if (referenced === undefined && record(row.module, `${at}.module`).kind !== "module")
        throw new TypeError(`${at}.module must be a ModuleRef {kind:"module",path}`);
      const module =
        referenced ??
        Object.freeze({
          kind: "module" as const,
          path: placementModulePath(
            placementRecord(row.module, ["kind", "path"], `${at}.module`).path,
            `${at}.module.path`,
          ),
        });
      return Object.freeze({
        kind: "existing-module",
        module,
        placement: declarationPlacement(row.placement, `${at}.placement`, base),
      });
    }
    case "jsx": {
      exact(row, ["kind", "parent", "placement"], at);
      const referenced =
        ref !== undefined && isRefRecord(row.parent) ? ref(row.parent, `${at}.parent`) : undefined;
      const parent =
        referenced ??
        (typeof row.parent === "string" && row.parent.startsWith("decl:")
          ? jsxParentDeclarationId(row.parent, `${at}.parent`)
          : (placementNode(row.parent, `${at}.parent`, false, base) as
              | SourceTargetComponentRefV1
              | AuthoredSiteAddress));
      return Object.freeze({
        kind: "jsx",
        parent,
        placement: jsxPlacement(row.placement, `${at}.placement`, base),
      });
    }
    default:
      throw new TypeError(`${at}.kind must be new-module, existing-module, jsx or route`);
  }
}

/** Own a placement; with `ref`, an existing module's `module` or a JSX `parent` may be a reference that `ref` owns. */
export function ownSourceTargetTemplatePlacementV1(
  value: unknown,
  at?: string,
): SourceTargetTemplatePlacementV1;
export function ownSourceTargetTemplatePlacementV1<R>(
  value: unknown,
  at: string,
  ref: SourceTargetRefOwnerV1<R>,
): SourceTargetTemplatePlacementV1<R>;
export function ownSourceTargetTemplatePlacementV1<R>(
  value: unknown,
  at = "placement",
  ref?: SourceTargetRefOwnerV1<R>,
): SourceTargetTemplatePlacementV1<R> {
  return ownPlacement(value, at, ref);
}

/**
 * Own a template create `{template, fills, placement, name?}`: an `instance.create` entry's. `at` prefixes the field paths of every refusal, which is a
 * `CatalogFillShapeError` naming the field; with `ref`, fills and the placement admit references,
 * and the placement's short handles join `base`.
 */
export function ownSourceTargetTemplateFillRequestV1<R>(
  value: unknown,
  at: string | undefined,
  ref: SourceTargetRefOwnerV1<R>,
  base?: string,
): SourceTargetTemplateFillRequestV1<R>;
export function ownSourceTargetTemplateFillRequestV1<R>(
  value: unknown,
  at?: string,
  ref?: SourceTargetRefOwnerV1<R>,
  base?: string,
): SourceTargetTemplateFillRequestV1<R> {
  const field = (name: string) => (at === undefined ? name : `${at}.${name}`);
  const row = record(value, at ?? "a template create");
  const extra = Object.keys(row).find(
    (key) => !["template", "fills", "placement", "name"].includes(key),
  );
  if (extra !== undefined)
    throw new CatalogFillShapeError(
      field(extra),
      "template, fills, placement or name",
      `A template create takes template, fills, placement and name, not ${extra}`,
    );
  const template = row.template;
  if (template !== null && typeof template === "object" && Object.hasOwn(template, "blueprint"))
    throw new CatalogFillShapeError(
      field("template"),
      "a template: {library} or {project: {path, export}}",
      "An instance.create fills one template; assembly.create {blueprint, params, placements} creates an assembly from a blueprint",
    );
  if (row.name !== undefined && (typeof row.name !== "string" || row.name.length === 0))
    throw new CatalogFillShapeError(
      field("name"),
      "a non-empty declaration name",
      `${field("name")} must be a non-empty declaration name`,
    );
  /** A plain refusal of one part, as a refusal naming that part's field. */
  const part = <T>(name: string, expected: string, own: (partAt: string) => T): T => {
    try {
      return own(field(name));
    } catch (error) {
      if (
        error instanceof TypeError &&
        !(error instanceof CatalogFillShapeError) &&
        (error as { code?: unknown }).code === undefined
      ) {
        throw new CatalogFillShapeError(field(name), expected, error.message);
      }
      throw error;
    }
  };
  return Object.freeze({
    template: part("template", "a template: {library} or {project: {path, export}}", (partAt) =>
      ownSourceTargetTemplateRefV1(template, partAt),
    ),
    fills: part("fills", "a slot map of fill values by slot", (partAt) =>
      ownFills(row.fills, partAt, 0, ref),
    ),
    placement: part(
      "placement",
      "a placement: route, new-module, existing-module or jsx",
      (partAt) => ownPlacement(row.placement, partAt, ref, base),
    ),
    ...(row.name === undefined ? {} : { name: row.name as string }),
  });
}

/** A removal's `collections`: `"remove"`, or absent. `at` is the field path. */
export function ownSourceTargetRemovalCollectionsV1(value: unknown, at: string): "remove" {
  if (value !== "remove")
    throw new CatalogFillShapeError(at, "remove", `${at} is "remove" or absent`);
  return "remove";
}

// ---------------------------------------------------------------------------
// Attached programs

/** One declared attachment operation of `set_program_attachment`. */
export type SourceTargetAttachmentOperationV1 = Readonly<{
  operationId: string;
  priority: number;
  /** An authored JSX site of the declaration's roster. */
  anchor: AuthoredSiteRef;
  entry: Readonly<{ modulePath: string; exportName: string }>;
}> &
  (
    | Readonly<{ kind: "insert-before" | "insert-after" }>
    | Readonly<{ kind: "replace-handler"; event: string }>
  );

/** A declaration: operations whose anchors are sites of exactly `rosterId`. */
export interface SourceTargetAttachmentDeclarationV1 {
  readonly rosterId: string;
  readonly operations: readonly SourceTargetAttachmentOperationV1[];
}

/** The contract a saved program revision records for its declared operations. */
export interface SourceTargetAttachmentContractV1 {
  /** The accepted base the contract was derived at. */
  readonly base: Readonly<{ acceptedRevisionId: string; acceptedRecordId: string }>;
  /**
   * The one native host every anchor resolves to, by its site: the component declaration's row,
   * or the native control-flow element's row for a row callback.
   */
  readonly host: AuthoredSiteRef;
  readonly operations: readonly Readonly<{
    operationId: string;
    kind: "insert-before" | "insert-after" | "replace-handler";
    event?: string;
    placement?: string;
    priority: number;
    anchor: AuthoredSiteRef;
    entry: Readonly<{ modulePath: string; exportName: string }>;
    /** The scope members the entry uses: binding name, syntactic kind and uses. */
    dependencies: readonly Readonly<{ name: string; kind: string; uses: readonly string[] }>[];
  }>[];
}

const ATTACHMENT_OPERATION_KINDS: ReadonlySet<string> = new Set([
  "insert-before",
  "insert-after",
  "replace-handler",
]);

function attachmentAddress(
  value: unknown,
  at: string,
  base: string | undefined,
): AuthoredSiteAddress {
  const joined = typeof value === "string" ? joinSiteHandleV1(value, base, at) : undefined;
  if (joined?.ok === false)
    throw new CatalogFillShapeError(at, "a handle, or a short handle beside base", joined.message);
  const handle = joined === undefined ? value : joined.handle;
  try {
    return typeof handle === "string"
      ? parseAuthoredSiteHandle(handle)
      : validateAuthoredSiteAddress(handle);
  } catch {
    throw new CatalogFillShapeError(
      at,
      "an anchor address application_read {node, attachments: true} returns",
      `${at} must be an anchor address returned by application_read {node, attachments: true}`,
    );
  }
}

/**
 * Own a `set_program_attachment` declaration: `null` clears it; otherwise 1..64 operations whose
 * anchors are addresses (handle, short handle joined to `base`, or object form) of one roster,
 * which becomes `rosterId`. Field values are checked again by program assembly (KST_ATTACHMENT_OPERATIONS_INVALID
 * `malformed-operations`).
 */
export function ownSourceTargetAttachmentDeclarationV1(
  value: unknown,
  at = "attachment",
  base?: string,
): SourceTargetAttachmentDeclarationV1 | null {
  if (value === null) return null;
  const row = exact(value, ["operations"], at);
  if (!Array.isArray(row.operations) || row.operations.length === 0 || row.operations.length > 64) {
    throw new TypeError(`${at}.operations must hold 1..64 operations`);
  }
  let rosterId: string | undefined;
  const operations = row.operations.map(
    (item: unknown, index): SourceTargetAttachmentOperationV1 => {
      const opAt = `${at}.operations[${index}]`;
      const kind = record(item, opAt).kind;
      if (typeof kind !== "string" || !ATTACHMENT_OPERATION_KINDS.has(kind)) {
        throw new TypeError(`${opAt}.kind must be insert-before, insert-after or replace-handler`);
      }
      const fields = [
        "operationId",
        "kind",
        "anchor",
        "entry",
        ...(kind === "replace-handler" ? ["event"] : []),
      ];
      const op = exact(
        item,
        Object.hasOwn(item as object, "priority") ? [...fields, "priority"] : fields,
        opAt,
      );
      const address = attachmentAddress(op.anchor, `${opAt}.anchor`, base);
      if (rosterId !== undefined && address.rosterId !== rosterId) {
        throw new TypeError(
          `${opAt}.anchor comes from another roster; take every anchor from one current application_read`,
        );
      }
      rosterId = address.rosterId;
      const entry = exact(op.entry, ["modulePath", "exportName"], `${opAt}.entry`);
      const priority = op.priority ?? 0;
      if (!Number.isSafeInteger(priority) || (priority as number) < 0)
        throw new TypeError(`${opAt}.priority must be a non-negative integer`);
      const common = {
        operationId: nonEmpty(op.operationId, `${opAt}.operationId`),
        priority: priority as number,
        anchor: address.ref,
        entry: Object.freeze({
          modulePath: nonEmpty(entry.modulePath, `${opAt}.entry.modulePath`),
          exportName: nonEmpty(entry.exportName, `${opAt}.entry.exportName`),
        }),
      };
      return kind === "replace-handler"
        ? Object.freeze({ ...common, kind, event: nonEmpty(op.event, `${opAt}.event`) })
        : Object.freeze({ ...common, kind: kind as "insert-before" | "insert-after" });
    },
  );
  return Object.freeze({ rosterId: rosterId!, operations: Object.freeze(operations) });
}

/** Template-instance and assembly operations over the selected source target. */
export type SourceTargetCatalogInstanceRepairV1 =
  | Readonly<{ kind: "rebind"; item: string }>
  /** An instance's takes `discardEdits: true`; an assembly's takes nothing else. */
  | Readonly<{ kind: "replace"; discardEdits?: true }>
  | Readonly<{ kind: "upgrade"; versions: "current" }>
  /** An assembly's missing part. */
  | Readonly<{ kind: "skip"; part: string }>
  | Readonly<{ kind: "recreate"; part: string }>;
/**
 * A catalog update's changes as its request gave them. The catalog-instance module decides which
 * its object takes and refuses the others naming the object they belong to. A template instance
 * takes `fills`, `override` (an assembly part's fills may change a slot that a parameter other
 * parts also read feeds, KST_ASSEMBLY_SHARED_PARAM_SLOT) and the `rebind`, `replace` and `upgrade` repairs. An assembly
 * takes `params`, `placements` of parts the update creates, conflict `resolutions` and the
 * `upgrade`, `skip`, `recreate` and `replace` repairs; its `replace` reprints the marker of a
 * record no module holds from accepted history (KST_ASSEMBLY_RECORD_MISSING). From a host caller an assembly
 * also takes `partFills` and `replan` (keys of present parts it plans again though the update
 * leaves their input as it is), and an instance takes `conflicts: "skip"` (in a batch, an update that
 * cannot keep the instance's hand edits changes nothing and its entry reports the refusal as
 * `blocked`); the model's tool takes none of them. Both take
 * `append`, alone (KST_APPEND_TARGET_NOT_UNIQUE `combined`).
 */
export type SourceTargetCatalogChangesV1<R = never> = Readonly<{
  fills?: SourceTargetUpdateFillsV1<R>;
  override?: true;
  repair?: SourceTargetCatalogInstanceRepairV1;
  params?: Readonly<Record<string, TemplateLiteralJsonV1>>;
  placements?: Readonly<Record<string, SourceTargetTemplatePlacementV1<R>>>;
  resolutions?: Readonly<Record<string, "keep" | "take">>;
  partFills?: Readonly<Record<string, SourceTargetAssemblyPartFillsV1<R>>>;
  replan?: readonly string[];
  conflicts?: "skip";
  append?: SourceTargetCatalogAppendV1<R> | SourceTargetCatalogItemsAppendV1;
}>;
/**
 * `append`: `children` added after the current children of child-list
 * slot `slot` of the one node of template `template` in the instance, or in an assembly's present
 * parts, without restating the list. A child without `key` gets one as the update allocates it.
 */
export type SourceTargetCatalogAppendV1<R = never> = Readonly<{
  template: SourceTargetTemplateRefV1;
  slot: string;
  children: readonly Readonly<{
    key?: string;
    template: SourceTargetTemplateRefV1;
    fills: SourceTargetTemplateFillsV1<R>;
  }>[];
}>;
/**
 * `append` of `items` after the recorded items of literal list slot `slot` (one recorded as an
 * array, or an unfilled aggregate list, such as RecordDetail's `aggregateFields`, which holds none) of
 * the one node of template `template`, without restating the list.
 */
export type SourceTargetCatalogItemsAppendV1 = Readonly<{
  template: SourceTargetTemplateRefV1;
  slot: string;
  items: readonly TemplateLiteralJsonV1[];
}>;
/**
 * New fills for one present part of an assembly, by part key, in the assembly's own update. They
 * are recorded as that part's overrides against the expansion at the update's parameters, as the
 * part's own update would record them after it. One of two forms. `fills` replaces whole root
 * slots; with `override` the change is this part's alone, so it may change a slot that a parameter
 * other parts also read feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT). `at` gives
 * values at override addresses inside the part, `root/<slot>` or `<child key>/<slot>`: each is
 * written into the part as the update's parameters leave it, so every slot it does not name keeps
 * the value derived there and records no override. It takes no `override`.
 */
export type SourceTargetAssemblyPartFillsV1<R = never> =
  | Readonly<{ fills: SourceTargetUpdateFillsV1<R>; override?: true }>
  | Readonly<{ at: Readonly<Record<string, SourceTargetTemplateFillValueV1<R>>> }>;
export type SourceTargetCatalogInstanceQueryV1 =
  | Readonly<{ kind: "list" }>
  | Readonly<{ kind: "read"; id: string }>
  | Readonly<{ kind: "detach"; id: string }>
  | (Readonly<{ kind: "update"; id: string }> & SourceTargetCatalogChangesV1)
  | Readonly<{ kind: "assembly-list" }>
  | Readonly<{ kind: "assembly-read"; id: string }>
  | (Readonly<{ kind: "assembly-update"; id: string }> & SourceTargetCatalogChangesV1)
  /** Without `part` the whole assembly; with it only that part's membership. */
  | Readonly<{ kind: "assembly-detach"; id: string; part?: string }>
  /**
   * Removal: an instance's generated code, or every present
   * part's and the assembly record. A collection stays unless `collections: "remove"`. `edges` are
   * the application projection's at the basis (none on a program target).
   */
  | Readonly<{
      kind: "remove";
      id: string;
      collections?: "remove";
      edges: readonly SourceTargetCatalogRemovalEdgeV1[];
    }>
  | Readonly<{
      kind: "assembly-remove";
      id: string;
      collections?: "remove";
      edges: readonly SourceTargetCatalogRemovalEdgeV1[];
    }>;
/** A removal query of a template instance; its `collections` is the removal entries' too. */
export type SourceTargetCatalogRemoveQueryV1 = Extract<
  SourceTargetCatalogInstanceQueryV1,
  { readonly kind: "remove" }
>;
/** An application projection edge as removal planning reads it: its kind and the node ids at its ends. */
export interface SourceTargetCatalogRemovalEdgeV1 {
  readonly kind: string;
  readonly from: string;
  readonly to: string;
}
/**
 * A module that held removed code and stays, and why: other code, another assembly's record, a
 * side-effect import, an area record, or a comment outside the removed code (an `@area` tag block
 * alone does not keep it).
 */
export interface SourceTargetCatalogRemovalKeptModuleV1 {
  readonly path: string;
  readonly reason: "code" | "assembly-record" | "side-effect-import" | "area-record" | "comments";
}
/**
 * What a removal took and left. The removed modules are the
 * plan's `removed`. `references: "advisory"` goes with removed collections: the edge check found
 * no reader outside the removal, but edges list only what they find, and the gate refuses typed
 * reads of a removed collection, not string-typed ones (`recordHref`, a relationship's
 * `collection`, `info.list`). `menu` names the navigation instance that held a removed page's
 * menu item: its fills updated (`fills`, a clean instance), or the item removed from its code by
 * `route.remove` (`code`, a diverged one). `deadLinks` are the `links-to` edges into a removed
 * route from code that stays, which list the links found, not all; a declaration whose menu item
 * went is listed when it still holds a string matching the route.
 */
export interface SourceTargetCatalogRemovalV1 {
  readonly instances: readonly string[];
  readonly declarations: readonly {
    readonly instance: string;
    readonly path: string;
    readonly name: string;
  }[];
  /** Full paths of the removed route rows. */
  readonly routes: readonly string[];
  readonly collections: readonly string[];
  readonly references?: "advisory";
  readonly kept: readonly SourceTargetCatalogRemovalKeptModuleV1[];
  readonly menu?: readonly { readonly instance: string; readonly how: "fills" | "code" }[];
  readonly deadLinks: readonly { readonly from: string; readonly to: string }[];
  /** An assembly removal: the parts removed, and those kept: a created collection, a detached part, a borrowed collection. */
  readonly assembly?: {
    readonly id: string;
    readonly removed: readonly string[];
    readonly kept: readonly {
      readonly part: string;
      readonly state: "collection" | "detached" | "borrowed";
    }[];
  };
  /**
   * An `area.delete`: the area, every member it deleted by node id,
   * each inferred one `inferred: "unreachable"` (unreachable after the delete), and the collection
   * members it kept without `collections: "remove"`.
   */
  readonly area?: {
    readonly slug: string;
    readonly members: readonly { readonly node: string; readonly inferred?: "unreachable" }[];
    readonly collections: readonly string[];
  };
}
/** An update the host prepares, retains and replays: a template instance's by its `i:` id, or an assembly's by its `a:` id. */
export type SourceTargetCatalogUpdateQueryV1 = Extract<
  SourceTargetCatalogInstanceQueryV1,
  { readonly kind: "update" | "assembly-update" }
>;

/** Own a public repair value shared by the MCP surface and persisted query decoder. */
export function ownSourceTargetCatalogInstanceRepairV1(
  value: unknown,
): SourceTargetCatalogInstanceRepairV1 {
  const row = record(value, "repair");
  if (row.kind === "rebind") {
    exact(row, ["kind", "item"], "rebind repair");
    if (typeof row.item !== "string" || !/^project:.+#.+$/u.test(row.item))
      throw new TypeError("rebind item must be project:<path>#<export>");
    return Object.freeze({ kind: "rebind", item: row.item });
  }
  if (row.kind === "replace") {
    if (!("discardEdits" in row)) {
      exact(row, ["kind"], "replace repair");
      return Object.freeze({ kind: "replace" });
    }
    exact(row, ["kind", "discardEdits"], "replace repair");
    if (row.discardEdits !== true)
      throw new TypeError("replace repair's discardEdits must be true");
    return Object.freeze({ kind: "replace", discardEdits: true });
  }
  if (row.kind === "upgrade") {
    exact(row, ["kind", "versions"], "upgrade repair");
    if (row.versions !== "current")
      throw new TypeError('upgrade repair requires versions: "current"');
    return Object.freeze({ kind: "upgrade", versions: "current" });
  }
  if (row.kind === "skip" || row.kind === "recreate") {
    exact(row, ["kind", "part"], `${row.kind} repair`);
    if (typeof row.part !== "string" || row.part.length === 0)
      throw new TypeError(`${row.kind} repair requires an assembly part key`);
    return Object.freeze(
      row.kind === "skip"
        ? { kind: "skip" as const, part: row.part }
        : { kind: "recreate" as const, part: row.part },
    );
  }
  throw new TypeError("repair.kind must be rebind, replace, upgrade, skip or recreate");
}

/** An update's fill value at `at`: every child it holds, at any depth, carries its key. A reference holds no child. */
function requireUpdateKeys<R>(fill: SourceTargetTemplateFillValueV1<R>, at: string): void {
  if (fill === null) return;
  const child = (
    item: { readonly key?: string; readonly fills: SourceTargetTemplateFillsV1<unknown> },
    childAt: string,
  ): void => {
    if (item.key === undefined)
      throw new CatalogFillShapeError(
        `${childAt}.key`,
        "the recorded child key from template_instance_read, or a new stable c: key for a new child",
        `${childAt}.key requires the recorded child key from template_instance_read; give a new child a new stable c: key`,
      );
    for (const [slot, nested] of Object.entries(item.fills))
      requireUpdateKeys(nested, `${childAt}.fills.${slot}`);
  };
  const kind = (fill as { readonly kind?: unknown }).kind;
  if (kind === "child-template")
    child(
      fill as unknown as Extract<
        SourceTargetTemplateFillValueV1<never>,
        { readonly kind: "child-template" }
      >,
      at,
    );
  else if (kind === "child-list")
    (
      fill as unknown as Extract<
        SourceTargetTemplateFillValueV1<never>,
        { readonly kind: "child-list" }
      >
    ).items.forEach((item, index) => child(item, `${at}.items[${index}]`));
}
/**
 * An update's fills. `keyed`: every child carries its key, checked here; an `instance.update`'s
 * `changes.fills` leaves that to its host, which names the recorded keys a child without one means.
 */
function ownUpdateFills<R>(
  value: unknown,
  at: string,
  ref?: SourceTargetRefOwnerV1<R>,
  keyed = true,
): SourceTargetUpdateFillsV1<R> {
  const fills = ownFills<R | null>(value, at, 0, ref, true);
  if (keyed)
    for (const [slot, fill] of Object.entries(fills)) requireUpdateKeys(fill, `${at}.${slot}`);
  return fills;
}
/** One part's fills of an assembly update: whole root slots with an optional `override`, or values at override addresses. */
function ownAssemblyPartFills<R>(
  value: unknown,
  at: string,
  ref?: SourceTargetRefOwnerV1<R>,
): SourceTargetAssemblyPartFillsV1<R> {
  const given = record(value, at);
  if (Object.hasOwn(given, "at")) {
    exact(given, ["at"], at);
    return Object.freeze({
      at: Object.freeze(
        Object.fromEntries(
          Object.entries(record(given.at, `${at}.at`)).map(([address, fill]) => {
            const fillAt = `${at}.at.${address}`;
            const slash = address.indexOf("/");
            const node = address.slice(0, Math.max(slash, 0)),
              slot = address.slice(slash + 1);
            if ((node !== "root" && !/^c:[a-z0-9]+$/u.test(node)) || !SLOT_ID.test(slot))
              throw new TypeError(`${fillAt} must be an address root/<slot> or <child key>/<slot>`);
            const owned = ownFillValue(fill, fillAt, 0, ref);
            requireUpdateKeys(owned, fillAt);
            return [address, owned];
          }),
        ),
      ),
    });
  }
  exact(given, Object.hasOwn(given, "override") ? ["fills", "override"] : ["fills"], at);
  if (Object.hasOwn(given, "override") && given.override !== true)
    throw new TypeError(`${at}.override is true or absent`);
  return Object.freeze({
    fills: ownUpdateFills(given.fills, `${at}.fills`, ref),
    ...(given.override === true ? { override: true as const } : {}),
  });
}

/**
 * An `append`: a template, a slot id and a non-empty list of children in create form, each fill
 * admitting what `ref` owns, or of literal `items`.
 */
function ownAppend<R>(
  value: unknown,
  at: string,
  ref?: SourceTargetRefOwnerV1<R>,
): SourceTargetCatalogAppendV1<R> | SourceTargetCatalogItemsAppendV1 {
  const has = (field: string) =>
    value !== null && typeof value === "object" && Object.hasOwn(value, field);
  if (has("items") === has("children") && value !== null && typeof value === "object")
    throw new TypeError(`${at}: append takes exactly one of children or items`);
  if (has("items")) {
    const row = exact(value, ["template", "slot", "items"], at);
    if (typeof row.slot !== "string" || !SLOT_ID.test(row.slot))
      throw new TypeError(`${at}.slot must be a slot id of the template`);
    if (!Array.isArray(row.items) || row.items.length === 0)
      throw new TypeError(`${at}.items must be a non-empty array of the list's items`);
    return Object.freeze({
      template: ownSourceTargetTemplateRefV1(row.template, `${at}.template`),
      slot: row.slot,
      items: Object.freeze(row.items.map((item, index) => json(item, `${at}.items[${index}]`))),
    });
  }
  const row = exact(value, ["template", "slot", "children"], at);
  if (typeof row.slot !== "string" || !SLOT_ID.test(row.slot))
    throw new TypeError(`${at}.slot must be a slot id of the template`);
  if (!Array.isArray(row.children) || row.children.length === 0)
    throw new TypeError(`${at}.children must be a non-empty array of children`);
  return Object.freeze({
    template: ownSourceTargetTemplateRefV1(row.template, `${at}.template`),
    slot: row.slot,
    children: Object.freeze(
      row.children.map((item, index) => {
        const childAt = `${at}.children[${index}]`;
        const child = exact(
          item,
          [
            "template",
            "fills",
            ...(item !== null && typeof item === "object" && Object.hasOwn(item, "key")
              ? ["key"]
              : []),
          ],
          childAt,
        );
        return Object.freeze({
          ...(Object.hasOwn(child, "key") ? { key: childKey(child.key, childAt) } : {}),
          template: ownSourceTargetTemplateRefV1(child.template, `${childAt}.template`),
          fills: ownFills(child.fills, `${childAt}.fills`, 1, ref),
        });
      }),
    ),
  });
}

const CATALOG_CHANGES = [
  "fills",
  "override",
  "repair",
  "params",
  "placements",
  "resolutions",
  "partFills",
  "replan",
  "conflicts",
  "append",
];
/** The changes only a host's batch update takes. */
const HOST_CHANGES = ["partFills", "replan", "conflicts"];
/** What a batch update takes: `repair` runs alone in a one-entry request, and `HOST_CHANGES` are a host's. */
const BATCH_CHANGES = CATALOG_CHANGES.filter(
  (key) => key !== "repair" && !HOST_CHANGES.includes(key),
);
/**
 * Own an `application_write` update's changes (`ownApplicationWriteRequestV1`): the fields of a
 * catalog update, without `repair` unless `options.repair` admits it, for a one-entry request, and
 * without `partFills`, `replan` and `conflicts` unless `options.host` admits them.
 * Each field is checked in its own form; which fields an object takes is the catalog-instance
 * module's refusal, not this owner's. `at` is the changes' field path (`operations[1].changes`)
 * and prefixes every field path; `ref` owns the references that fills and placements admit, and
 * a placement's short handles join `options.base`.
 */
export function ownSourceTargetCatalogChangesV1<R>(
  value: unknown,
  at: string,
  ref: SourceTargetRefOwnerV1<R>,
  options?: { readonly host?: true; readonly repair?: true; readonly base?: string },
): SourceTargetCatalogChangesV1<R> {
  return ownCatalogChanges(
    record(value, at),
    [],
    at,
    ref,
    [
      ...BATCH_CHANGES,
      ...(options?.host === true ? HOST_CHANGES : []),
      ...(options?.repair === true ? ["repair"] : []),
    ],
    options?.base,
  );
}
function ownCatalogChanges<R>(
  row: Record<string, unknown>,
  ignore: readonly string[],
  at?: string,
  ref?: SourceTargetRefOwnerV1<R>,
  accepted: readonly string[] = CATALOG_CHANGES,
  base?: string,
): SourceTargetCatalogChangesV1<R> {
  const field = (name: string) => (at === undefined ? name : `${at}.${name}`);
  const unknown = Object.keys(row).find((key) => !ignore.includes(key) && !accepted.includes(key));
  if (unknown !== undefined)
    throw new TypeError(`A catalog update's changes are ${accepted.join(", ")}, not ${unknown}`);
  if (Object.hasOwn(row, "override") && row.override !== true)
    throw new TypeError(`${field("override")} is true or absent`);
  const fills = Object.hasOwn(row, "fills")
    ? ownUpdateFills(row.fills, field("fills"), ref, false)
    : undefined;
  const repair = Object.hasOwn(row, "repair")
    ? ownSourceTargetCatalogInstanceRepairV1(row.repair)
    : undefined;
  const params = Object.hasOwn(row, "params")
    ? ownSourceTargetBlueprintParamsV1(row.params, field("params"))
    : undefined;
  const placements = Object.hasOwn(row, "placements")
    ? ownBlueprintPlacements(row.placements, field("placements"), ref, base)
    : undefined;
  const resolutions = Object.hasOwn(row, "resolutions")
    ? (Object.freeze(
        Object.fromEntries(
          Object.entries(record(row.resolutions, field("resolutions"))).map(([key, resolution]) => {
            if (resolution !== "keep" && resolution !== "take")
              throw new TypeError(`${field("resolutions")}.${key} must be "keep" or "take"`);
            return [key, resolution];
          }),
        ),
      ) as Readonly<Record<string, "keep" | "take">>)
    : undefined;
  const partFills = Object.hasOwn(row, "partFills")
    ? (Object.freeze(
        Object.fromEntries(
          Object.entries(record(row.partFills, field("partFills"))).map(([part, value]) => [
            part,
            ownAssemblyPartFills(value, `${field("partFills")}.${part}`, ref),
          ]),
        ),
      ) as Readonly<Record<string, SourceTargetAssemblyPartFillsV1<R>>>)
    : undefined;
  let replan: readonly string[] | undefined;
  if (Object.hasOwn(row, "replan")) {
    if (
      !Array.isArray(row.replan) ||
      !row.replan.every((part) => typeof part === "string" && part !== "")
    )
      throw new TypeError(`${field("replan")} is an array of part keys`);
    replan = Object.freeze([...(row.replan as string[])]);
  }
  if (Object.hasOwn(row, "conflicts") && row.conflicts !== "skip")
    throw new TypeError(`${field("conflicts")} is "skip" or absent`);
  const append = Object.hasOwn(row, "append")
    ? ownAppend(row.append, field("append"), ref)
    : undefined;
  return Object.freeze({
    ...(fills === undefined ? {} : { fills }),
    ...(row.override === true ? { override: true as const } : {}),
    ...(repair === undefined ? {} : { repair }),
    ...(params === undefined ? {} : { params }),
    ...(placements === undefined ? {} : { placements }),
    ...(resolutions === undefined ? {} : { resolutions }),
    ...(partFills === undefined ? {} : { partFills }),
    ...(replan === undefined ? {} : { replan }),
    ...(row.conflicts === "skip" ? { conflicts: "skip" as const } : {}),
    ...(append === undefined ? {} : { append }),
  });
}
/**
 * Decode a catalog update as the tool surface forms it and as admission and invocation replay
 * retain it. Each field is checked in its own form and the id against its kind; which fields a
 * kind takes is the catalog-instance module's refusal, not this decoder's.
 */
export function ownCatalogInstanceUpdateQueryV1(value: unknown): SourceTargetCatalogUpdateQueryV1 {
  const row = record(value, "catalog update");
  const unknown = Object.keys(row).find(
    (key) => key !== "kind" && key !== "id" && !CATALOG_CHANGES.includes(key),
  );
  if (unknown !== undefined)
    throw new TypeError(`A catalog update takes id, ${CATALOG_CHANGES.join(", ")}, not ${unknown}`);
  if (row.kind !== "update" && row.kind !== "assembly-update")
    throw new TypeError("catalog update kind must be update or assembly-update");
  if (
    typeof row.id !== "string" ||
    !(row.kind === "update" ? CATALOG_INSTANCE_ID_PATTERN_V1 : CATALOG_ASSEMBLY_ID_PATTERN_V1).test(
      row.id,
    )
  ) {
    throw new TypeError(
      row.kind === "update"
        ? "A template-instance update needs a template-instance id (i:…)"
        : "An assembly update needs an assembly id (a:…)",
    );
  }
  return Object.freeze({
    kind: row.kind,
    id: row.id,
    ...ownCatalogChanges<never>(row, ["kind", "id"]),
  }) as SourceTargetCatalogUpdateQueryV1;
}
export interface SourceTargetCatalogInstanceStatusV1 {
  readonly integrity: "clean" | "diverged";
  readonly item: "resolved" | "missing" | "version-unavailable";
  readonly upgrade: "none" | "available";
}
/** A member's backlink; `record` is `missing` when no module holds the assembly record it names. */
export interface SourceTargetCatalogInstanceAssemblyV1 {
  readonly id: string;
  readonly part: string;
  readonly record?: "missing";
}
export interface SourceTargetCatalogInstanceSummaryV1 {
  readonly id: string;
  readonly item: string;
  readonly name: string;
  readonly path: string;
  readonly status: SourceTargetCatalogInstanceStatusV1;
  readonly assembly?: SourceTargetCatalogInstanceAssemblyV1;
}
export interface SourceTargetCatalogInstanceReadV1 {
  readonly record: InstanceRecordV1;
  readonly root: { readonly path: string; readonly name: string };
  readonly members: readonly {
    readonly key: string;
    readonly use: number;
    readonly path: string;
    readonly name: string;
  }[];
  readonly status: SourceTargetCatalogInstanceStatusV1;
  readonly assembly?: SourceTargetCatalogInstanceAssemblyV1;
}
/** An assembly: its record's fields, its module, its integrity and each part's state, `missing` when no instance carries a `present` part. */
export interface SourceTargetCatalogAssemblyV1 {
  readonly id: string;
  readonly path: string;
  readonly blueprint: { readonly name: string; readonly version: string };
  readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
  /** Text cannot change a record, so it is always `clean`. */
  readonly integrity: "clean";
  readonly upgrade: "none" | "available";
  readonly parts: Readonly<
    Record<
      string,
      {
        readonly state: "present" | "off" | "skipped" | "detached" | "borrowed" | "missing";
        readonly instance?: string;
        readonly placement?: Readonly<Record<string, TemplateLiteralJsonV1>>;
      }
    >
  >;
  readonly borrowed: Readonly<Record<string, string>>;
}
export type SourceTargetCatalogInstanceResultV1 =
  | Readonly<{ kind: "listed"; instances: readonly SourceTargetCatalogInstanceSummaryV1[] }>
  | Readonly<{ kind: "read"; instance: SourceTargetCatalogInstanceReadV1 }>
  | Readonly<{ kind: "assemblies"; assemblies: readonly SourceTargetCatalogAssemblyV1[] }>
  | Readonly<{ kind: "assembly"; assembly: SourceTargetCatalogAssemblyV1 }>
  /** `assembly`: a part's own detach also listed it `detached` in this assembly's record. */
  | Readonly<{
      kind: "planned";
      basis: string;
      files: readonly TargetSourceFileV1[];
      removed?: readonly string[];
      assembly?: Readonly<{ id: string; part: string }>;
      removal?: SourceTargetCatalogRemovalV1;
    }>
  | Readonly<{ kind: "refused"; diagnostics: readonly GateDiagnostic[] }>;
