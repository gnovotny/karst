import { describe, expect, it } from "vitest";

import {
  InstallableAttachmentSelectionV1,
  installAttachmentSelectionV1,
  ownAttachmentExecutionSelectionV1,
  type AttachmentCompositionWitnessV1,
  type AttachmentEntryV1,
  type AttachmentExecutionSelectionV1,
  type AttachmentOperationV1,
  type AttachmentSelectionPageV1,
  type AuthoredSiteRef,
} from "../src/index";
import {
  BASE,
  EDIT_BUTTON,
  composition,
  deleteButton,
  entryRef,
  hex,
  refusal,
  rowBadge,
  selectionAt,
  site,
  successorOf,
} from "./attachment-selection-fixtures";

const opening = (
  witness?: AttachmentCompositionWitnessV1,
  scope: Partial<AttachmentExecutionSelectionV1["scope"]> = {},
) => selectionAt(witness, scope);

describe("attachment composition and selection identity", () => {
  it("canonicalizes input order", () => {
    const witness = composition();
    const reordered = composition([
      rowBadge(),
      deleteButton({ operations: [...deleteButton().operations].reverse() }),
    ]);
    expect(reordered.witnessId).toBe(witness.witnessId);
    expect(witness.entries.map((entry) => entry.programId)).toEqual(["audit-badge", "row-delete"]);
    const insert = witness.entries[1]!.operations[0]!;
    expect(insert.dependencies.map((row) => row.binding.name)).toEqual(["editing", "setEditing"]);
    expect(insert.dependencies[0]!.uses).toEqual(["read", "call"]);
  });

  it("pins the identity preimages", () => {
    const witness = composition();
    expect(witness.witnessId).toBe("acw3_b3:cced67374339928c8b55c607a894e0ef");
    expect(opening(witness).selectionId).toBe("aes1_b3:e369e334cdff30c0f56932ff18350e8f");
  });

  it("keeps composition identity independent of host, scope and epoch", () => {
    const witness = composition();
    const first = opening(witness);
    const other = opening(witness, { hostIncarnation: "host-2" });
    expect(other.composition.witnessId).toBe(first.composition.witnessId);
    expect(other.selectionId).not.toBe(first.selectionId);
    const hooksOff = composition([], false);
    expect(hooksOff.witnessId).not.toBe(composition([]).witnessId);
  });

  it("carries each entry's host site and refuses an entry without one", () => {
    const witness = composition([deleteButton({ host: site("s9", "OrdersTable") })]);
    expect(witness.entries[0]!.host).toEqual(site("s9", "OrdersTable"));
    const { host: _, ...hostless } = deleteButton();
    expect(refusal(() => composition([hostless as AttachmentEntryV1])).params).toEqual({
      reason: "shape",
      field: "composition.entries[0]",
    });
    expect(
      refusal(() =>
        composition([deleteButton({ host: { siteId: "s1" } as unknown as AuthoredSiteRef })]),
      ).params,
    ).toEqual({ reason: "shape", field: "composition.entries[0].host" });
  });

  it("orders operations by priority, Program ID, then operation ID", () => {
    expect(composition().order).toEqual([
      { programId: "row-delete", operationId: "edit-dispatch" },
      { programId: "audit-badge", operationId: "badge" },
      { programId: "row-delete", operationId: "delete-button" },
    ]);
  });

  it("refuses a forged selection id", () => {
    const forgedId = {
      ...opening(),
      selectionId: `aes1_b3:${hex("f")}`,
    } as AttachmentExecutionSelectionV1;
    const error = refusal(() => ownAttachmentExecutionSelectionV1(forgedId));
    expect(error.params).toEqual({ reason: "identity", field: "selection.selectionId" });
  });

  it("refuses duplicate programs, operations and bindings", () => {
    expect(refusal(() => composition([deleteButton(), deleteButton()])).params).toEqual({
      reason: "duplicate",
      field: "composition.entries",
    });
    const op = deleteButton().operations[1]!;
    const twice = deleteButton({
      operations: [op, { ...op, dependencies: [op.dependencies[0]!, op.dependencies[0]!] }],
    });
    expect(refusal(() => composition([twice])).code).toBe("KST_ATTACHMENT_SELECTION_MALFORMED");
  });

  it("changes the composition id for each bound field", () => {
    const edit = (
      entry: AttachmentEntryV1,
      change: Partial<AttachmentOperationV1>,
    ): AttachmentEntryV1 => ({
      ...entry,
      operations: [{ ...entry.operations[0]!, ...change } as AttachmentOperationV1],
    });
    const dependency = {
      binding: { site: site("s2"), name: "editing" },
      kind: "signal-getter",
      uses: ["read"],
    } as const;
    const withDep = (change: object) =>
      edit(rowBadge(), { dependencies: [{ ...dependency, ...change }] });
    const baseline = composition([withDep({})]).witnessId;
    const variants: readonly [string, AttachmentCompositionWitnessV1][] = [
      ...(Object.keys(BASE) as (keyof typeof BASE)[]).map(
        (field) =>
          [
            field,
            composition([withDep({})], true, {
              ...BASE,
              [field]: BASE[field].replace(/[0-9]{32}$/u, hex("e")),
            }),
          ] as [string, AttachmentCompositionWitnessV1],
      ),
      ["programId", composition([{ ...withDep({}), programId: "audit-badges" }])],
      ["revisionId", composition([{ ...withDep({}), revisionId: `mpr1_b3:${hex("e")}` }])],
      [
        "compatibilityId",
        composition([{ ...withDep({}), compatibilityId: `mpc1_b3:${hex("e")}` }]),
      ],
      ["host", composition([{ ...withDep({}), host: site("s6") }])],
      [
        "hostProfileId",
        composition([
          {
            ...withDep({}),
            profile: { interpreter: "relaxed", hostProfileId: "relaxed/v7" },
          },
        ]),
      ],
      ["kind", composition([edit(withDep({}), { kind: "insert-after" })])],
      ["operationId", composition([edit(withDep({}), { operationId: "badges" })])],
      ["priority", composition([edit(withDep({}), { priority: 11 })])],
      ["anchor", composition([edit(withDep({}), { anchor: site("s5") })])],
      [
        "entry.modulePath",
        composition([
          edit(withDep({}), { entry: entryRef("Badge", "karst-programs/audit-badge/other.tsx") }),
        ]),
      ],
      [
        "entry.exportName",
        composition([
          edit(withDep({}), {
            entry: entryRef("Badge2", "karst-programs/audit-badge/badge.tsx"),
          }),
        ]),
      ],
      ["binding.site", composition([withDep({ binding: { site: site("s3"), name: "editing" } })])],
      ["binding.name", composition([withDep({ binding: { site: site("s2"), name: "editing2" } })])],
      ["binding.kind", composition([withDep({ kind: "memo" })])],
      ["binding.uses", composition([withDep({ uses: ["read", "call"] })])],
    ];
    for (const [field, witness] of variants) expect(witness.witnessId, field).not.toBe(baseline);
    expect(
      composition([edit(withDep({}), { kind: "insert-after", placement: "parent-tail" })])
        .witnessId,
      "placement",
    ).not.toBe(composition([edit(withDep({}), { kind: "insert-after" })]).witnessId);
    expect(composition([], false).witnessId, "attachmentHooks").not.toBe(composition([]).witnessId);
    const handler = composition([deleteButton()]);
    const otherEvent = deleteButton({
      operations: [
        { ...deleteButton().operations[0]!, event: "onDblClick" } as AttachmentOperationV1,
        deleteButton().operations[1]!,
      ],
    });
    expect(composition([otherEvent]).witnessId, "event").not.toBe(handler.witnessId);

    const selection = opening(composition());
    for (const [field, other] of [
      ["projectInstanceId", opening(composition(), { projectInstanceId: "local-app:other" })],
      ["hostIncarnation", opening(composition(), { hostIncarnation: "host-2" })],
      ["epoch", successorOf(selection)],
      ["witnessId", opening(composition([rowBadge()]))],
    ] as const)
      expect(other.selectionId, field).not.toBe(selection.selectionId);
    expect(successorOf(selection, undefined, 2).selectionId, "epoch value").not.toBe(
      successorOf(selection).selectionId,
    );
  });

  it("refuses an epoch that disagrees with its predecessor", () => {
    expect(
      refusal(() => opening(composition(), { predecessorId: `aes1_b3:${hex("f")}` })).params,
    ).toEqual({ reason: "shape", field: "selection.scope.epoch" });
    expect(refusal(() => opening(composition(), { epoch: 1 })).params).toEqual({
      reason: "shape",
      field: "selection.scope.epoch",
    });
  });

  it("refuses binding and entry export names that are not identifiers", () => {
    for (const name of ["1st", "set-editing", "a b"]) {
      const entry = withName(name);
      expect(refusal(() => composition([entry])).params).toEqual({
        reason: "shape",
        field: "composition.entries[0].operations[0].dependencies[0].binding.name",
      });
    }
    expect(composition([withName("$état_1")]).entries).toHaveLength(1);
    const badEntry = rowBadge({
      operations: [
        {
          ...rowBadge().operations[0]!,
          entry: entryRef("default-export"),
        } as AttachmentOperationV1,
      ],
    });
    expect(refusal(() => composition([badEntry])).params).toEqual({
      reason: "shape",
      field: "composition.entries[0].operations[0].entry.exportName",
    });
  });
});

function withName(name: string): AttachmentEntryV1 {
  return rowBadge({
    operations: [
      {
        ...rowBadge().operations[0]!,
        dependencies: [{ binding: { site: site("s2"), name }, kind: "let", uses: ["read"] }],
      } as AttachmentOperationV1,
    ],
  });
}

describe("attachment composition refusals", () => {
  it("refuses two replacements of one handler slot, naming both", () => {
    const rival = {
      ...rowBadge(),
      programId: "bulk-edit",
      operations: [
        {
          kind: "replace-handler",
          operationId: "takeover",
          priority: 99,
          anchor: EDIT_BUTTON,
          entry: entryRef("takeover"),
          event: "onClick",
          dependencies: [],
        },
      ],
    } satisfies AttachmentEntryV1;
    const error = refusal(() => composition([deleteButton(), rival]));
    expect(error.code).toBe("KST_ATTACHMENT_HANDLER_CONFLICT");
    expect(error.repair.id).toBe("resolve-attachment-conflict");
    expect(error.params).toMatchObject({
      event: "onClick",
      first: { programId: "row-delete", operationId: "edit-dispatch" },
      second: { programId: "bulk-edit", operationId: "takeover" },
    });
    const otherEvent = {
      ...rival,
      operations: [{ ...rival.operations[0], event: "onDblClick" }],
    } satisfies AttachmentEntryV1;
    expect(composition([deleteButton(), otherEvent]).entries).toHaveLength(2);
  });

  it("refuses follow-up and unknown operations with typed repair", () => {
    for (const [kind, reason] of [
      ["replace-value", "follow-up-operation"],
      ["before-server-entry", "follow-up-operation"],
      ["hide-element", "unknown-operation"],
    ] as const) {
      const entry = {
        ...rowBadge(),
        operations: [
          {
            kind,
            operationId: "later",
            priority: 0,
            anchor: EDIT_BUTTON,
            entry: entryRef("later"),
            dependencies: [],
          },
        ],
      };
      const error = refusal(() => composition([entry as unknown as AttachmentEntryV1]));
      expect(error.code).toBe("KST_ATTACHMENT_OPERATION_UNSUPPORTED");
      expect(error.fault).toBe("user");
      expect(error.repair).toEqual({
        id: "use-supported-attachment-operation",
        params: { reason, programId: "audit-badge", operationId: "later", operation: kind },
      });
    }
  });

  it("refuses live private scope for strict programs and assignment to non-assignable bindings", () => {
    const strict = deleteButton({
      profile: { interpreter: "strict", hostProfileId: "bounded-nf/server-v1" },
    });
    expect(refusal(() => composition([strict])).params).toMatchObject({
      reason: "strict-live-scope",
      operationId: "delete-button",
    });
    const strictHandlerOnly = { ...rowBadge(), profile: strict.profile };
    expect(composition([strictHandlerOnly]).entries).toHaveLength(1);

    const op = deleteButton().operations[1]!;
    const assignGetter = deleteButton({
      operations: [
        {
          ...op,
          dependencies: [
            {
              binding: { site: site("s2"), name: "editing" },
              kind: "signal-getter",
              uses: ["assign"],
            },
          ],
        },
      ],
    });
    expect(refusal(() => composition([assignGetter])).params).toMatchObject({
      reason: "non-assignable-binding",
    });
    const assignLet = deleteButton({
      operations: [
        {
          ...op,
          dependencies: [
            { binding: { site: site("s2"), name: "draft" }, kind: "let", uses: ["read", "assign"] },
          ],
        },
      ],
    });
    expect(composition([assignLet]).entries).toHaveLength(1);
  });

  it("refuses insert-before at a parent tail", () => {
    const entry = rowBadge({
      operations: [
        { ...rowBadge().operations[0]!, placement: "parent-tail" } as AttachmentOperationV1,
      ],
    });
    expect(refusal(() => composition([entry])).params).toEqual({
      reason: "unsupported-placement",
      programId: "audit-badge",
      operationId: "badge",
      operation: "insert-before",
    });
    for (const placement of ["static-sibling", "parent-tail"] as const) {
      const after = rowBadge({
        operations: [
          {
            ...rowBadge().operations[0]!,
            kind: "insert-after",
            placement,
          } as AttachmentOperationV1,
        ],
      });
      expect(composition([after]).entries).toHaveLength(1);
    }
  });
});

describe("page installation of a delivered selection", () => {
  const PAGE: AttachmentSelectionPageV1 = {
    hostIncarnation: "host-1",
    base: BASE,
    installed: null,
  };

  it("installs a newer epoch for the running base, skipping epochs", () => {
    const first = installAttachmentSelectionV1(opening(), PAGE);
    expect(InstallableAttachmentSelectionV1.is(first)).toBe(true);
    let latest = first.selection;
    for (let index = 0; index < 3; index += 1)
      latest = successorOf(latest, composition([rowBadge()]));
    const skipped = installAttachmentSelectionV1(latest, { ...PAGE, installed: first });
    expect(skipped.selection.scope.epoch).toBe(3);
    const replay = refusal(() =>
      installAttachmentSelectionV1(first.selection, { ...PAGE, installed: skipped }),
    );
    expect(replay.code).toBe("KST_PAGE_REFUSED_ATTACHMENT_SELECTION");
    expect(replay.repair).toEqual({
      id: "refetch-attachment-selection",
      params: { reason: "stale-epoch", expected: ">3", actual: "0" },
    });
  });

  it("refuses another host incarnation and a stale or foreign base", () => {
    expect(
      refusal(() => installAttachmentSelectionV1(opening(), { ...PAGE, hostIncarnation: "host-2" }))
        .params,
    ).toEqual({ reason: "host-incarnation", expected: "host-2", actual: "host-1" });
    const running = { ...BASE, acceptedRevisionId: `apr2_b3:${hex("9")}` } as const;
    expect(
      refusal(() => installAttachmentSelectionV1(opening(), { ...PAGE, base: running })).params,
    ).toEqual({
      reason: "stale-base",
      expected: running.acceptedRevisionId,
      actual: BASE.acceptedRevisionId,
    });
    const restamped = { ...BASE, acceptedRecordId: `aprr3_b3:${hex("9")}` } as const;
    const foreign = refusal(() =>
      installAttachmentSelectionV1(opening(), { ...PAGE, base: restamped }),
    );
    expect(foreign.code).toBe("KST_PAGE_REFUSED_ATTACHMENT_SELECTION");
    expect(foreign.params).toMatchObject({
      reason: "foreign-base",
      actual: BASE.acceptedRecordId,
    });
  });

  it("cannot be fabricated from a selection value", () => {
    const selection = opening();
    expect(() => Reflect.construct(InstallableAttachmentSelectionV1, [selection])).toThrow(
      TypeError,
    );
    const forged = Object.create(
      InstallableAttachmentSelectionV1.prototype,
    ) as InstallableAttachmentSelectionV1;
    expect(InstallableAttachmentSelectionV1.is(forged)).toBe(false);
    expect(InstallableAttachmentSelectionV1.is({ selection })).toBe(false);
    expect(
      refusal(() =>
        installAttachmentSelectionV1(successorOf(selection), { ...PAGE, installed: forged }),
      ).params,
    ).toEqual({ reason: "shape", field: "installed" });
  });
});
