/**
 * Attachment support as queries: what an attachment may do at one anchor, and which bindings it
 * sees there.
 *
 * Every consumer (contract derivation and requalification, anchor discovery) asks about specific
 * anchors through `AttachmentSupportV1`, never about a whole table. An executor's provider answers:
 * the compiled one here from the ESM support tables (`attachment-hooks.ts`), which the compiler
 * emits as a byproduct; a provider may also compute each answer on demand.
 *
 * Answers carry site refs only. The ESM host ordinal, element slot and handler slot stay in the
 * table and the page's view of it (hook ABI).
 */
import {
  authoredSiteRefKey,
  type AttachmentPlacementCase,
  type AuthoredSiteRef,
  type SlotId,
} from "@karst/atlas";

import {
  ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED_CODE,
  ATTACHMENT_ANCHOR_UNSUPPORTED_CODE,
  attachmentAnchorRefusalCode,
  type AttachmentBindingFactV1,
  type AttachmentHandlerRefusalV1,
  type AttachmentHostFactsV1,
  type AttachmentOperationRefusalV1,
  type AttachmentPositionSupportV1,
  type AttachmentSupportTableV1,
} from "./attachment-hooks";

export { attachmentAnchorRefusalCode };

/** Why an anchor has no support answer (KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING's reasons). */
export type AttachmentAnchorUnavailableV1 =
  | "no-declaration"
  | "no-support-table"
  | "unknown-anchor";

/** One authored event attribute at an anchor: replaceable, or the refusal. */
export type AttachmentAnchorHandlerV1 =
  | { readonly event: string }
  | { readonly event: string; readonly refused: AttachmentHandlerRefusalV1 };

/** What the operations of one anchor are supported with, and the anchor's host. */
export interface AttachmentAnchorAnswerV1 {
  readonly ref: AuthoredSiteRef;
  /** Its host's site ref (`AttachmentHostFactsV1.site`); null when nothing at it is supported. */
  readonly host: AuthoredSiteRef | null;
  readonly before: AttachmentPositionSupportV1;
  readonly after: AttachmentPositionSupportV1;
  /** One row per authored event attribute, in attribute order (`event` is e.g. `onClick`). */
  readonly handlers: readonly AttachmentAnchorHandlerV1[];
}

/**
 * Attachment support of one accepted base. Answers are pure and may be cached by the provider. A
 * provider that answered `anchor()` with a host answers `scope()` for that anchor for its whole
 * lifetime: a lazy provider holds what it computes from, and facts no longer held surface as no
 * provider for the base (`support-unavailable`), never as an undefined scope.
 */
export interface AttachmentSupportV1 {
  /** The anchor's support, or why there is none. */
  anchor(
    ref: AuthoredSiteRef,
  ): AttachmentAnchorAnswerV1 | { readonly refused: AttachmentAnchorUnavailableV1 };
  /**
   * The bindings visible at the anchor, innermost first: each visible name exactly once, as its
   * innermost binding; a shadowed outer binding is never listed. Undefined when the anchor has no
   * answer or no host.
   */
  scope(ref: AuthoredSiteRef): readonly AttachmentBindingFactV1[] | undefined;
}

/**
 * The support of one operation at one anchor: its placement case, its replaceable event, or the
 * coded refusal. A missing event attribute refuses as `unsupported-handler`.
 */
export function attachmentOperationSupportV1(
  answer: Pick<AttachmentAnchorAnswerV1, "ref" | "before" | "after" | "handlers">,
  operation: AttachmentOperationRefusalV1["params"]["operation"],
  event: string | null = null,
):
  | { readonly placement: AttachmentPlacementCase }
  | { readonly event: string }
  | AttachmentOperationRefusalV1 {
  const refuse = (
    reason: AttachmentOperationRefusalV1["params"]["reason"],
  ): AttachmentOperationRefusalV1 => {
    const params = Object.freeze({ anchor: answer.ref, operation, event, reason });
    return Object.freeze(
      attachmentAnchorRefusalCode(reason) === ATTACHMENT_ANCHOR_UNSUPPORTED_CODE
        ? {
            code: ATTACHMENT_ANCHOR_UNSUPPORTED_CODE,
            fault: "user" as const,
            params,
            repairId: "choose-supported-attachment-anchor" as const,
          }
        : {
            code: ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED_CODE,
            fault: "system" as const,
            params,
            repairId: "report-system-fault" as const,
          },
    );
  };
  if (operation === "replace-handler") {
    const handler = answer.handlers.find((item) => item.event === event);
    if (handler === undefined) return refuse("unsupported-handler");
    return "refused" in handler ? refuse(handler.refused) : { event: handler.event };
  }
  const position = operation === "insert-before" ? answer.before : answer.after;
  return "placement" in position ? { placement: position.placement } : refuse(position.refused);
}

/** The declaration slot whose support holds an anchor, or null outside module-level declarations. */
export function attachmentDeclarationSlotV1(ref: AuthoredSiteRef): SlotId | null {
  const container = ref.container;
  if (container.kind !== "declaration" || container.declaration.scope !== "module") return null;
  return `${container.declaration.modulePath}#${container.declaration.localName}` as SlotId;
}

interface Answered {
  readonly answer: AttachmentAnchorAnswerV1;
  readonly scope: readonly AttachmentBindingFactV1[] | undefined;
}

/** Tables are immutable compiler output, so their answers are computed once per table. */
const ANSWERS = new WeakMap<AttachmentSupportTableV1, ReadonlyMap<string, Answered>>();

function answersOf(table: AttachmentSupportTableV1): ReadonlyMap<string, Answered> {
  let answers = ANSWERS.get(table);
  if (answers !== undefined) return answers;
  const hosts = new Map<number, AttachmentHostFactsV1>(table.hosts.map((row) => [row.host, row]));
  const built = new Map<string, Answered>();
  for (const row of table.anchors) {
    const host = row.host === null ? null : hosts.get(row.host);
    // A supported anchor names a registered host; a table without its facts is a compiler fault.
    if (host === undefined)
      throw new TypeError(`attachment support table has no facts for host ${row.host}`);
    built.set(
      authoredSiteRefKey(row.ref),
      Object.freeze({
        answer: Object.freeze({
          ref: row.ref,
          host: host === null ? null : host.site,
          before: row.before,
          after: row.after,
          handlers: Object.freeze(
            row.handlers.map((handler) =>
              Object.freeze(
                "refused" in handler
                  ? { event: handler.event, refused: handler.refused }
                  : { event: handler.event },
              ),
            ),
          ),
        }),
        scope: host === null ? undefined : host.bindings,
      }),
    );
  }
  answers = built;
  ANSWERS.set(table, answers);
  return answers;
}

/** The compiled (ESM) provider over a base's support tables by declaration slot. */
export function attachmentSupportFromTablesV1(
  tables: ReadonlyMap<SlotId, AttachmentSupportTableV1>,
): AttachmentSupportV1 {
  const resolve = (ref: AuthoredSiteRef): Answered | AttachmentAnchorUnavailableV1 => {
    const slot = attachmentDeclarationSlotV1(ref);
    if (slot === null) return "no-declaration";
    const table = tables.get(slot);
    if (table === undefined) return "no-support-table";
    return answersOf(table).get(authoredSiteRefKey(ref)) ?? "unknown-anchor";
  };
  return Object.freeze({
    anchor(ref: AuthoredSiteRef) {
      const resolved = resolve(ref);
      return typeof resolved === "string" ? Object.freeze({ refused: resolved }) : resolved.answer;
    },
    scope(ref: AuthoredSiteRef) {
      const resolved = resolve(ref);
      return typeof resolved === "string" ? undefined : resolved.scope;
    },
  });
}
