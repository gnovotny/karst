// Shared attachment-selection fixtures: the OrdersTable Delete-button journey.
import { expect } from "vitest";

import {
  AttachmentSelectionErrorV1,
  attachmentCompositionWitnessV1,
  attachmentExecutionSelectionV1,
  type AttachmentCompositionWitnessV1,
  type AttachmentEntryV1,
  type AttachmentExecutionSelectionV1,
  type AttachmentSelectionBaseV1,
  type AuthoredSiteRef,
} from "../src/index";

export const hex = (digit: string) => digit.repeat(32);

export const BASE: AttachmentSelectionBaseV1 = {
  acceptedRevisionId: `apr2_b3:${hex("1")}`,
  acceptedRecordId: `aprr3_b3:${hex("2")}`,
  rosterId: `b3:${hex("3")}`,
};

export const site = (siteId: string, localName = "OrdersRow"): AuthoredSiteRef => ({
  container: {
    kind: "declaration",
    declaration: { scope: "module", modulePath: "src/OrdersTable.tsx", localName },
  },
  siteId,
});
export const EDIT_BUTTON = site("s4");
/** The host every fixture anchor resolves to. */
export const ROW_HOST = site("s1");
const PROFILE = { interpreter: "relaxed", hostProfileId: "relaxed/v10" } as const;
export const entryRef = (
  exportName: string,
  modulePath = "karst-programs/row-delete/delete.tsx",
) => ({ modulePath, exportName });

export function deleteButton(overrides: Partial<AttachmentEntryV1> = {}): AttachmentEntryV1 {
  return {
    programId: "row-delete",
    revisionId: `mpr1_b3:${hex("a")}`,
    compatibilityId: `mpc1_b3:${hex("b")}`,
    profile: PROFILE,
    host: ROW_HOST,
    operations: [
      {
        kind: "replace-handler",
        operationId: "edit-dispatch",
        priority: 0,
        anchor: EDIT_BUTTON,
        entry: entryRef("edit"),
        event: "onClick",
        dependencies: [],
      },
      {
        kind: "insert-after",
        operationId: "delete-button",
        priority: 10,
        anchor: EDIT_BUTTON,
        entry: entryRef("Delete"),
        placement: "parent-tail",
        dependencies: [
          {
            binding: { site: site("s2"), name: "setEditing" },
            kind: "signal-setter",
            uses: ["call"],
          },
          {
            binding: { site: site("s2"), name: "editing" },
            kind: "signal-getter",
            uses: ["call", "read"],
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function rowBadge(overrides: Partial<AttachmentEntryV1> = {}): AttachmentEntryV1 {
  return {
    programId: "audit-badge",
    revisionId: `mpr1_b3:${hex("c")}`,
    compatibilityId: `mpc1_b3:${hex("d")}`,
    profile: PROFILE,
    host: ROW_HOST,
    operations: [
      {
        kind: "insert-before",
        operationId: "badge",
        priority: 10,
        anchor: EDIT_BUTTON,
        entry: entryRef("Badge", "karst-programs/audit-badge/badge.tsx"),
        placement: "static-sibling",
        dependencies: [],
      },
    ],
    ...overrides,
  };
}

export function composition(
  entries: readonly AttachmentEntryV1[] = [deleteButton(), rowBadge()],
  attachmentHooks = true,
  base: AttachmentSelectionBaseV1 = BASE,
): AttachmentCompositionWitnessV1 {
  return attachmentCompositionWitnessV1({
    revision: 1,
    base,
    hookAbi: { version: 1, attachmentHooks },
    entries,
  });
}

export const SCOPE = {
  projectInstanceId: "local-app:orders",
  scope: "project",
  hostIncarnation: "host-1",
  epoch: 0,
  predecessorId: null,
} as const;

export function selectionAt(
  witness: AttachmentCompositionWitnessV1 = composition(),
  scope: Partial<AttachmentExecutionSelectionV1["scope"]> = {},
): AttachmentExecutionSelectionV1 {
  return attachmentExecutionSelectionV1({ scope: { ...SCOPE, ...scope }, composition: witness });
}

export function successorOf(
  current: AttachmentExecutionSelectionV1,
  witness: AttachmentCompositionWitnessV1 = current.composition,
  epoch = current.scope.epoch + 1,
): AttachmentExecutionSelectionV1 {
  return selectionAt(witness, { ...current.scope, epoch, predecessorId: current.selectionId });
}

export function refusal(run: () => unknown): AttachmentSelectionErrorV1 {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AttachmentSelectionErrorV1);
    return error as AttachmentSelectionErrorV1;
  }
  throw new Error("expected a coded refusal");
}
