/**
 * The product agent's attachment surface: anchors for `application_read`, over
 * the base's compiled support tables, `attach_program` mapping onto the coordinator, and the
 * inspection views. The coordinator and its tables are fakes here; the scripted journey runs the
 * real ones.
 */
import { attachmentSupportFromTablesV1 } from "../../client-compiler/src/compile/attachment-support";
import { describe, expect, it } from "vitest";

import type { AttachmentSupportTableV1 } from "@karst/client-compiler";
import type { ApplicationElementSiteV1 } from "@karst/authoring-surface/application-projection-contract";
import type { SlotId } from "@karst/atlas";

import {
  createAttachmentAuthoringV1,
  type AttachmentAuthoringPortsV1,
} from "../src/attachment-authoring.js";
import type {
  AttachmentCoordinatorV1,
  AttachmentHostEntryV1,
  AttachmentRepairOffersV1,
} from "../src/attachment-coordinator.js";
import { attachmentRequestRefusalV1 } from "../src/attachment-qualification.js";
import { EDIT_BUTTON, ROW_HOST, hex, site } from "../../atlas/test/attachment-selection-fixtures";
import { acceptedWithHooks, id } from "./attachment-accepted-fixture";

const accepted = acceptedWithHooks;

const ROSTER = id("b3:", "3");
const SLOT = "src/OrdersTable.tsx#OrdersRow" as SlotId;
/** OrdersRow: the Edit button supports a tail insert and its onClick; a spread `<div>` supports nothing. */
const TABLE: AttachmentSupportTableV1 = {
  revision: 2,
  anchors: [
    {
      ref: EDIT_BUTTON,
      host: 0,
      element: 1,
      before: { refused: "fragment-sibling" },
      after: { placement: "parent-tail" },
      handlers: [{ event: "onClick", handler: 0 }],
    },
    {
      ref: site("s9"),
      host: null,
      element: null,
      before: { refused: "spread" },
      after: { refused: "spread" },
      handlers: [],
    },
  ],
  hosts: [
    {
      host: 0,
      site: ROW_HOST,
      bindings: [
        {
          name: "editing",
          site: site("s2"),
          kind: "signal-getter",
          assignable: false,
          position: ["d0", "[0]"],
        },
        {
          name: "row",
          site: null,
          kind: "parameter",
          assignable: false,
          position: ["p0"],
        } as never,
      ],
    },
  ],
};

function element(
  ref: ApplicationElementSiteV1["address"]["ref"] = EDIT_BUTTON,
): Omit<ApplicationElementSiteV1, "line"> {
  return {
    address: { rosterId: ROSTER, ref },
    head: { kind: "intrinsic", tag: "button" },
    direct: false,
  };
}

const SELECTION = `aes1_b3:${hex("f")}`;

function fakeCoordinator(
  entries: readonly AttachmentHostEntryV1[] = [],
  offers?: Partial<AttachmentRepairOffersV1>,
) {
  const calls: { readonly method: string; readonly request: unknown }[] = [];
  const admitted = (method: string) => async (request: unknown) => {
    calls.push({ method, request });
    if ((request as { expectedSelectionId: string }).expectedSelectionId !== SELECTION) {
      return {
        kind: "refused" as const,
        diagnostics: [attachmentRequestRefusalV1("stale-selection", "row-delete")],
      };
    }
    return {
      kind: "admitted" as const,
      selection: { selection: { selectionId: `aes1_b3:${hex("e")}` } },
    };
  };
  const coordinator = {
    current: () => ({ selection: { selectionId: SELECTION } }),
    entries: () => entries,
    diagnostics: () => [],
    // An agent read checks first (FIRST RENDER).
    check: async (programId?: string) => {
      calls.push({ method: "check", request: programId ?? null });
      return null;
    },
    attach: admitted("attach"),
    update: admitted("update"),
    detach: admitted("detach"),
    repair: admitted("repair"),
    repairOffers: async () => ({ selectionId: SELECTION, entries: [], bulk: null, ...offers }),
  } as unknown as AttachmentCoordinatorV1;
  return { coordinator, calls };
}

function authoring(overrides: Partial<AttachmentAuthoringPortsV1> = {}) {
  return createAttachmentAuthoringV1({
    coordinator: () => undefined,
    accepted: () => accepted(true),
    support: () => attachmentSupportFromTablesV1(new Map([[SLOT, TABLE]])),
    configuredHooks: async () => true,
    programs: { open: async () => null },
    ...overrides,
  });
}

describe("attachment discovery", () => {
  it("serves an anchor's operations, its host's site and the bindings it sees at the accepted base", async () => {
    const facts = await authoring().attachmentAnchors([element()]);
    expect(facts.base.rosterId).toBe(ROSTER);
    expect(facts.unavailable).toBeUndefined();
    expect(facts.declarations).toEqual([
      {
        declaration: SLOT,
        anchors: [
          {
            address: { rosterId: ROSTER, ref: EDIT_BUTTON },
            host: { rosterId: ROSTER, ref: ROW_HOST },
            bindings: [
              {
                name: "editing",
                kind: "signal-getter",
                assignable: false,
                position: ["d0", "[0]"],
                targetable: true,
              },
              {
                name: "row",
                kind: "parameter",
                assignable: false,
                position: ["p0"],
                targetable: false,
              },
            ],
            operations: [
              {
                kind: "insert-before",
                supported: false,
                refusal: {
                  code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
                  reason: "fragment-sibling",
                },
              },
              { kind: "insert-after", supported: true, placement: "parent-tail" },
              { kind: "replace-handler", event: "onClick", supported: true },
            ],
          },
        ],
      },
    ]);
  });

  it("counts elements without compiled support by KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING reason instead of inventing facts", async () => {
    const moduleSite = {
      container: { kind: "module", modulePath: "src/OrdersTable.tsx" },
      siteId: "s1",
    } as const;
    const facts = await authoring().attachmentAnchors([
      element(),
      element(site("s7")),
      element(site("s8")),
      element(site("s1", "Other")),
      element(moduleSite),
      element(site("s9")),
    ]);
    expect(facts.unavailable).toEqual([
      { reason: "unknown-anchor", count: 2 },
      { reason: "no-support-table", count: 1 },
      { reason: "no-declaration", count: 1 },
    ]);
    // A spread element is an anchor whose inserts both refuse and that has no handler.
    const [declaration] = facts.declarations;
    expect(declaration!.anchors.map((anchor) => anchor.host)).toEqual([
      { rosterId: ROSTER, ref: ROW_HOST },
      null,
    ]);
    expect(declaration!.anchors[1]!.operations.every((op) => !op.supported)).toBe(true);
    expect(declaration!.anchors[1]!.bindings).toEqual([]);
  });

  it("serves no declaration for a node without elements", async () => {
    expect(await authoring().attachmentAnchors([])).toMatchObject({ declarations: [] });
  });

  it("refuses with hooks off and says the setting is a user action", async () => {
    const off = authoring({ accepted: () => accepted(false), configuredHooks: async () => false });
    await expect(off.attachmentAnchors([element()])).rejects.toMatchObject({
      code: "KST_ATTACHMENT_HOOKS_OFF",
      fault: "user",
      repair: {
        id: "enable-attachment-hooks",
        params: { setting: "execution.attachmentHooks", programs: [] },
      },
      message: expect.stringContaining(
        "Ask the user to set execution.attachmentHooks: true in karst.config.json",
      ),
    });
    const pending = authoring({
      accepted: () => accepted(false),
      configuredHooks: async () => true,
    });
    await expect(pending.attachmentAnchors([element()])).rejects.toMatchObject({
      code: "KST_ATTACHMENT_HOOKS_OFF",
      message: expect.stringContaining("Ask the user to restart Karst"),
    });
  });

  it("refuses a read against another roster and a base without tables", async () => {
    const moved = {
      address: { rosterId: id("b3:", "4"), ref: EDIT_BUTTON },
      head: { kind: "intrinsic", tag: "button" },
    } as ApplicationElementSiteV1;
    await expect(authoring().attachmentAnchors([moved])).rejects.toMatchObject({
      code: "KST_SOURCE_TARGET_STALE",
    });
    await expect(
      authoring({ support: () => undefined }).attachmentAnchors([element()]),
    ).rejects.toMatchObject({
      code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
      fault: "system",
      repair: { params: { reason: "support-unavailable" } },
    });
  });
});

describe("attach_program", () => {
  it("refuses before the coordinator opens", async () => {
    const result = await authoring().attachProgram({
      action: "attach",
      programId: "row-delete",
      expectedSelectionId: SELECTION,
    } as never);
    expect(result).toMatchObject({
      outcome: "refused",
      selectionId: null,
      diagnostics: [
        { code: "KST_ATTACHMENT_REQUEST_REFUSED", repair: { params: { reason: "not-ready" } } },
      ],
    });
  });

  it("maps each action onto the coordinator and reports the request's selection", async () => {
    const { coordinator, calls } = fakeCoordinator();
    const surface = authoring({ coordinator: () => coordinator });
    const attached = await surface.attachProgram({
      action: "attach",
      programId: "row-delete",
      expectedSelectionId: SELECTION,
      expiresAt: 4_102_444_800_000,
    } as never);
    expect(attached).toEqual({
      action: "attach",
      programId: "row-delete",
      outcome: "admitted",
      selectionId: `aes1_b3:${hex("e")}`,
      diagnostics: [],
    });
    const revisionId = `mpr1_b3:${hex("a")}`;
    await surface.attachProgram({
      action: "repair",
      programId: "row-delete",
      expectedSelectionId: SELECTION,
      expectedRevisionId: revisionId,
      revisionId,
    } as never);
    await surface.attachProgram({
      action: "detach",
      programId: "row-delete",
      expectedSelectionId: SELECTION,
    } as never);
    expect(calls).toEqual([
      {
        method: "attach",
        request: {
          programId: "row-delete",
          expectedSelectionId: SELECTION,
          expiresAt: 4_102_444_800_000,
        },
      },
      {
        method: "repair",
        request: {
          programId: "row-delete",
          expectedSelectionId: SELECTION,
          expectedRevisionId: revisionId,
          revisionId,
        },
      },
      { method: "detach", request: { programId: "row-delete", expectedSelectionId: SELECTION } },
    ]);
  });

  it("returns a stale selection's refusal with refresh-attachment-selection and the running selection", async () => {
    const { coordinator } = fakeCoordinator();
    const result = await authoring({ coordinator: () => coordinator }).attachProgram({
      action: "update",
      programId: "row-delete",
      expectedSelectionId: `aes1_b3:${hex("0")}`,
    } as never);
    expect(result).toMatchObject({
      outcome: "refused",
      selectionId: SELECTION,
      diagnostics: [
        {
          code: "KST_ATTACHMENT_REQUEST_STALE",
          repair: { id: "refresh-attachment-selection", params: { reason: "stale-selection" } },
        },
      ],
    });
  });
});

describe("attachment inspection", () => {
  const revisionId = `mpr1_b3:${hex("a")}` as AttachmentHostEntryV1["revisionId"];
  const entry = (overrides: Partial<AttachmentHostEntryV1>): AttachmentHostEntryV1 => ({
    programId: "row-delete" as AttachmentHostEntryV1["programId"],
    revisionId,
    status: "active",
    persistence: "durable" as never,
    expiresAt: null,
    suspension: null,
    qualifiedAt: null,
    running: true,
    unavailable: null,
    unchecked: false,
    ...overrides,
  });

  it("separates running from suspended and carries the suspended entry's offer", async () => {
    const { coordinator: running, calls } = fakeCoordinator([entry({})]);
    expect(
      await authoring({ coordinator: () => running }).programView("row-delete" as never),
    ).toMatchObject({
      selectionId: SELECTION,
      declared: null,
      attached: { revisionId, isHead: false, state: "running", expiresAt: null, offer: null },
      pages: { status: "unknown" },
    });
    // The read checks only its own program at the current source before answering.
    expect(calls).toEqual([{ method: "check", request: "row-delete" }]);
    const reported = {
      status: "reported" as const,
      clients: 2,
      running: 1,
      draining: 0,
      failing: [
        {
          code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
          phase: "effect",
          cause: "TypeError",
          owners: 1,
        },
      ],
    };
    const asked: string[] = [];
    expect(
      await authoring({
        coordinator: () => running,
        pages: async (programId, selectionId) => {
          asked.push(`${programId} ${selectionId}`);
          return reported;
        },
      }).programView("row-delete" as never),
    ).toMatchObject({ attached: { state: "running" }, pages: reported });
    expect(asked).toEqual([`row-delete ${SELECTION}`]);
    const cause = [attachmentRequestRefusalV1("still-suspended", "row-delete")];
    const offer = {
      programId: "row-delete",
      expectedSelectionId: SELECTION,
      expectedRevisionId: revisionId,
      base: {
        acceptedRevisionId: id("apr2_b3:", "1"),
        acceptedRecordId: id("aprr3_b3:", "2"),
        rosterId: ROSTER,
      },
      suspendedAt: {
        acceptedRevisionId: id("apr2_b3:", "1"),
        acceptedRecordId: id("aprr3_b3:", "2"),
      },
      cause,
      remedy: "revise",
      headRevisionId: null,
      changes: [{ kind: "anchor", reason: "removed" }],
    };
    const suspended = fakeCoordinator(
      [entry({ status: "suspended", running: false, suspension: { diagnostics: cause } as never })],
      { entries: [offer as never] },
    ).coordinator;
    expect(
      await authoring({ coordinator: () => suspended }).programView("row-delete" as never),
    ).toMatchObject({
      attached: {
        state: "suspended",
        diagnostics: [{ code: "KST_ATTACHMENT_REQUEST_REFUSED" }],
        offer: {
          expectedSelectionId: SELECTION,
          expectedRevisionId: revisionId,
          remedy: "revise",
          headRevisionId: null,
          base: { rosterId: ROSTER },
          changes: [{ kind: "anchor", reason: "removed" }],
        },
      },
      pages: { status: "unknown" },
    });
  });

  it("reports the running and configured setting and whether a restart is required", async () => {
    const { coordinator } = fakeCoordinator();
    const bulk = { expectedSelectionId: SELECTION, programIds: ["row-delete"] };
    expect(
      await authoring({
        coordinator: () => coordinator,
        accepted: () => accepted(false),
      }).projectSummary(),
    ).toEqual({
      selectionId: SELECTION,
      hooks: { running: false, configured: true, restartRequired: true },
      bulkRepair: null,
      diagnostics: [],
    });
    const offered = fakeCoordinator([], { bulk: bulk as never }).coordinator;
    expect(await authoring({ coordinator: () => offered }).projectSummary()).toMatchObject({
      hooks: { running: true, configured: true, restartRequired: false },
      bulkRepair: bulk,
    });
  });
});
