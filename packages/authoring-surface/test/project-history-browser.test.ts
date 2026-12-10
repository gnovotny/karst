import { describe, expect, it } from "vitest";
import {
  narrowBrowserHistoryRequestV1,
  parseBrowserHistoryEventV1,
  parseBrowserHistoryRequestV1,
  parseHistoryShapeMisfitsV1,
  parseHistoryShapePrefilledChoicesV1,
  parseRestoreConfirmationV1,
  projectBrowserHistoryResultV1,
} from "../src/project-history-browser.js";
import {
  HISTORY_SHAPE_MISFITS_MAX_BYTES,
  type ProjectHistoryRequestV1,
} from "../src/project-history-contract.js";

const selector = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
};
const annotation = {
  revision: 1,
  accepted: selector,
  title: "First",
  description: "",
  milestoneId: null,
  titleSource: "supplied",
  titleFormatVersion: null,
  version: 2,
  sequence: 1,
  acceptedAt: 1_764_508_320_000,
  origin: "agent",
  restoreProvenance: null,
};
const milestone = {
  revision: 1,
  id: "ms1_one",
  title: "Work",
  description: "",
  status: "open",
  returnTarget: selector,
  returnTargetSequence: 1,
  version: 1,
  memberCount: 1,
};
const served = (value: unknown) => ({ revision: 2, outcome: "served", value });

describe("browser history projection", () => {
  it("projects current selection, latest, active, served, agentEditing, untouchedStarter and starterContent without carrying unrestricted project status", () => {
    const request = { kind: "read_history" as const, query: { kind: "status" as const } };
    const raw = served({
      incarnation: "service-1",
      latest: { ...selector, head: { seq: 5 } },
      shortLength: 8,
      selection: {
        mode: "historical",
        generation: 4,
        target: selector,
        origin: { kind: "revision" },
      },
      activation: { kind: "held", reason: "incompatible", detail: "" },
      project: {
        secret: "unrestricted",
        application: { kind: "active", ...selector, acceptedHead: { seq: 3 }, versionId: "v1" },
        promotion: {
          kind: "served",
          ...selector,
          acceptedHead: { seq: 3 },
          versionId: "v1",
          clientImageId: "b3:img",
          promotionCursor: { epoch: "e1", seq: 3 },
          publicationRef: "pp1_b3:p",
          availability: "active",
        },
      },
      agentEditing: true,
      untouchedStarter: "empty",
      starterContent: true,
    });
    const projected = projectBrowserHistoryResultV1(request, raw);
    expect(projected).toMatchObject({
      outcome: "served",
      value: {
        kind: "status",
        status: {
          incarnation: "service-1",
          latest: selector,
          latestSequence: 5,
          shortLength: 8,
          active: { selector, sequence: 3, versionId: "v1" },
          served: {
            selector,
            sequence: 3,
            versionId: "v1",
            clientImageId: "b3:img",
            promotionCursor: { epoch: "e1", seq: 3 },
            availability: "active",
          },
          agentEditing: true,
          untouchedStarter: "empty",
          starterContent: true,
        },
      },
    });
    expect(JSON.stringify(projected)).not.toContain("secret");
    expect(projectBrowserHistoryResultV1(request, projected)).toEqual(projected);
    expect(
      parseBrowserHistoryEventV1({
        revision: 2,
        kind: "status",
        status: (projected as { value: { status: unknown } }).value.status,
      }),
    ).toMatchObject({ kind: "status", status: { incarnation: "service-1", agentEditing: true } });
    // The status always carries the short length, 7 to 32 hex digits.
    for (const shortLength of [undefined, 6, 33])
      expect(() =>
        projectBrowserHistoryResultV1(
          request,
          served({ ...(raw.value as Record<string, unknown>), shortLength }),
        ),
      ).toThrow("short length");
    // The browser status always says whether an agent is editing.
    const { agentEditing: _editing, ...without } = raw.value as Record<string, unknown>;
    expect(() => projectBrowserHistoryResultV1(request, served(without))).toThrow(
      "agent editing is invalid",
    );
    // It always names the untouched starter, a non-empty string, or null.
    const status = raw.value as Record<string, unknown>;
    expect(
      projectBrowserHistoryResultV1(request, served({ ...status, untouchedStarter: null })),
    ).toMatchObject({ value: { status: { untouchedStarter: null } } });
    for (const untouchedStarter of [undefined, "", 1, false])
      expect(() =>
        projectBrowserHistoryResultV1(request, served({ ...status, untouchedStarter })),
      ).toThrow("untouched starter is invalid");
    // It always says whether the content is still the opening's.
    for (const starterContent of [undefined, null, "yes"])
      expect(() =>
        projectBrowserHistoryResultV1(request, served({ ...status, starterContent })),
      ).toThrow("starter content is invalid");
  });

  it("decodes bounded pages, exact details, update receipts, view holds, and restore confirmation", () => {
    const cases = [
      [
        { kind: "read_history", query: { kind: "revisions", limit: 25 } },
        {
          observationVersion: 3,
          order: "newest-first",
          entries: [{ sequence: 1, annotation }],
          nextCursor: null,
        },
        "revisions",
      ],
      [
        { kind: "read_history", query: { kind: "milestones", limit: 25 } },
        {
          observationVersion: 3,
          entries: [milestone],
          nextCursor: null,
          defaultMilestoneId: "ms1_one",
        },
        "milestones",
      ],
      [
        {
          kind: "read_history",
          query: { kind: "milestone-members", milestoneId: "ms1_one", limit: 25 },
        },
        {
          observationVersion: 3,
          milestoneId: "ms1_one",
          entries: [{ sequence: 1, selector }],
          nextCursor: null,
        },
        "milestone-members",
      ],
      [
        { kind: "read_history", query: { kind: "revision", selector } },
        { revision: annotation },
        "revision",
      ],
      [
        { kind: "read_history", query: { kind: "milestone", milestoneId: "ms1_one" } },
        milestone,
        "milestone",
      ],
      [
        {
          kind: "update_history",
          operationId: "create",
          operation: { kind: "create-milestone", title: "Work" },
        },
        { observationVersion: 4, changed: true, value: milestone },
        "update",
      ],
      [
        { kind: "view_revision", operationId: "view", target: { kind: "revision", selector } },
        {
          selection: {
            mode: "historical",
            generation: 1,
            target: selector,
            origin: { kind: "revision" },
          },
          activation: {
            kind: "held",
            reason: "incompatible",
            detail: "old image",
            diagnostics: [
              {
                code: "KST_HISTORY_TARGET_NOT_ACTIVATABLE",
                fault: "user",
                message: "Unavailable",
                repair: { id: "choose-history-target", params: { reason: "runtime-incompatible" } },
              },
            ],
          },
        },
        "view",
      ],
      [
        {
          kind: "restore_revision",
          operationId: "restore",
          target: { kind: "view" },
          expectedLatest: selector,
          expectedSelection: {
            mode: "historical",
            generation: 1,
            target: selector,
            origin: { kind: "revision" },
          },
        },
        {
          outcome: "confirmation-required",
          target: selector,
          confirmation: { assessmentId: `aa2_b3:${"c".repeat(32)}`, reasons: ["auth-effect"] },
        },
        "restore",
      ],
    ] as const;
    for (const [request, raw, kind] of cases) {
      const projected = projectBrowserHistoryResultV1(request, served(raw));
      expect(projected).toMatchObject({ outcome: "served", value: { kind } });
      expect(projectBrowserHistoryResultV1(request, projected)).toEqual(projected);
    }
  });

  it("decodes a restore delivery with no source folder and refuses unknown source kinds", () => {
    const request = {
      kind: "restore_revision",
      operationId: "restore",
      target: { kind: "view" },
      expectedLatest: selector,
      expectedSelection: {
        mode: "historical",
        generation: 1,
        target: selector,
        origin: { kind: "revision" },
      },
    } as const;
    const delivery = (kind: string) => ({
      sourceSynchronization: { kind },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    });
    const raw = (kind: string) =>
      served({
        outcome: "accepted",
        target: selector,
        accepted: selector,
        delivery: delivery(kind),
      });
    const projected = projectBrowserHistoryResultV1(request, raw("not-applicable"));
    expect(projected).toMatchObject({
      outcome: "served",
      value: { kind: "restore", delivery: { sourceSynchronization: { kind: "not-applicable" } } },
    });
    expect(projectBrowserHistoryResultV1(request, projected)).toEqual(projected);
    expect(() => projectBrowserHistoryResultV1(request, raw("elsewhere"))).toThrow();
  });

  it("decodes the coded warnings of an accepted restore", () => {
    const request = {
      kind: "restore_revision",
      operationId: "undo",
      target: { kind: "revision", selector },
      expectedLatest: selector,
    } as const;
    const warning = {
      code: "KST_RENAME_ANSWERS_INVALID",
      fault: "user",
      message: "KST_RENAME_ANSWERS_INVALID: the restore does not rename todo.b to a",
      repair: {
        id: "answer-shape-rename-questions",
        params: {
          reason: "composed-rename-dropped",
          rename: { kind: "field", entity: "todo", from: "b", to: "a" },
          because: "to-already-existed",
          keptAs: { entity: "todo", field: "b" },
        },
      },
    };
    const delivery = {
      sourceSynchronization: { kind: "not-applicable" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    };
    const projected = projectBrowserHistoryResultV1(
      request,
      served({
        outcome: "accepted",
        target: selector,
        accepted: selector,
        delivery,
        warnings: [warning],
      }),
    );
    expect(projected).toMatchObject({
      outcome: "served",
      value: { kind: "restore", outcome: "accepted", warnings: [warning] },
    });
    expect(projectBrowserHistoryResultV1(request, projected)).toEqual(projected);
  });

  it("rejects browser source reads and a successful wire value with the wrong tag", () => {
    expect(() =>
      narrowBrowserHistoryRequestV1({
        kind: "read_history",
        query: { kind: "source", selector, path: "src/App.tsx", offset: 0, limit: 1 },
      } as ProjectHistoryRequestV1),
    ).toThrow();
    // A short ref is the agent's and the CLI's; Helm names every revision by its full selector.
    expect(() =>
      parseBrowserHistoryRequestV1({
        kind: "view_revision",
        operationId: "view-ref",
        target: { kind: "revision", selector: { ref: "#3" } },
      }),
    ).toThrow("full selector");
    const request = {
      kind: "read_history" as const,
      query: { kind: "revisions" as const, limit: 1 },
    };
    expect(() =>
      projectBrowserHistoryResultV1(
        request,
        served({
          kind: "milestones",
          page: {
            observationVersion: 1,
            entries: [],
            nextCursor: null,
            defaultMilestoneId: null,
          },
        }),
      ),
    ).toThrow();
  });

  it("decodes misfits on a restore confirmation and a person's choices on its resubmission", () => {
    const request = {
      kind: "restore_revision",
      operationId: "undo-1",
      target: { kind: "revision", selector },
      expectedLatest: selector,
    } as const;
    const misfits = [
      {
        id: "enum/todo/status/archived",
        kind: "enum",
        entity: "todo",
        field: "status",
        value: "archived",
        rows: 3,
        options: [
          { action: "map-value", to: "open", rows: 3 },
          { action: "map-value", to: "done", rows: 3 },
        ],
        blockedBy: [{ entity: "comment", field: "todo", rows: 1 }],
      },
      {
        id: "not-null/todo/due",
        kind: "not-null",
        entity: "todo",
        field: "due",
        rows: 2,
        options: [
          { action: "set-value", input: "date", rows: 2 },
          { action: "delete-rows", rows: 2 },
        ],
        duplicating: [{ action: "set-value", input: "date" }],
      },
      {
        id: "not-null/todo/tags",
        kind: "not-null",
        entity: "todo",
        field: "tags",
        rows: 1,
        options: [
          { action: "set-value", input: "values", values: ["home", "work"], rows: 1 },
          { action: "delete-rows", rows: 1 },
        ],
      },
      {
        id: "enum/todo/shares/ben",
        kind: "enum",
        entity: "todo",
        field: "shares",
        value: "ben",
        rows: 2,
        options: [
          { action: "remove-value", rows: 2 },
          { action: "delete-rows", rows: 2 },
        ],
        emptying: 1,
      },
      {
        id: "removed-data/todo/",
        kind: "removed-data",
        entity: "todo",
        field: "",
        rows: 4,
        options: [{ action: "delete-removed", rows: 4 }],
      },
    ];
    const confirmation = { assessmentId: `aa2_b3:${"c".repeat(32)}`, reasons: [], misfits };
    const projected = projectBrowserHistoryResultV1(
      request,
      served({ outcome: "confirmation-required", target: selector, confirmation }),
    );
    expect(projected).toEqual({
      revision: 2,
      outcome: "served",
      value: { kind: "restore", outcome: "confirmation-required", target: selector, confirmation },
    });
    expect(projectBrowserHistoryResultV1(request, projected)).toEqual(projected);
    for (const invalid of [
      { ...confirmation, misfits: [] },
      { assessmentId: confirmation.assessmentId, reasons: [] },
      {
        ...confirmation,
        misfits: [{ ...misfits[0], options: [{ action: "map-value", to: "done" }] }],
      },
      { ...confirmation, misfits: [{ ...misfits[0], kind: "other" }] },
      // Only removed data of a whole entity has no field.
      { ...confirmation, misfits: [{ ...misfits[0], field: "" }] },
      { ...confirmation, misfits: [{ ...misfits[3], emptying: -1 }] },
      { ...confirmation, misfits: [{ ...misfits[3], emptying: 0 }] },
      {
        ...confirmation,
        misfits: [
          {
            ...misfits[2],
            options: [{ action: "set-value", input: "values", values: [], rows: 1 }],
          },
        ],
      },
    ]) {
      expect(() =>
        projectBrowserHistoryResultV1(
          request,
          served({ outcome: "confirmation-required", target: selector, confirmation: invalid }),
        ),
      ).toThrow();
    }
    const answer = {
      ...request,
      confirmation: {
        assessmentId: confirmation.assessmentId,
        reasons: [],
        choices: {
          "enum/todo/status/archived": { action: "map-value", to: "done" },
          "not-null/todo/due": { action: "set-value", value: 1_700_000_000_000 },
          "enum/todo/shares/ben": { action: "remove-value" },
          "not-null/todo/tags": { action: "set-value", value: ["work"] },
          "removed-data/todo/": { action: "delete-removed" },
        },
      },
    };
    expect(parseBrowserHistoryRequestV1(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
    for (const choices of [
      {},
      { "not-null/todo/due": { action: "set-value", value: null } },
      { "enum/todo/status/archived": { action: "map-value" } },
      { "enum/todo/status/archived": { action: "delete-rows", to: "done" } },
      { "enum/todo/status/archived": { action: "rename" } },
      { "removed-data/todo/": { action: "delete-removed", to: "done" } },
      { "enum/todo/shares/ben": { action: "remove-value", to: "dev" } },
    ]) {
      expect(() =>
        parseBrowserHistoryRequestV1({
          ...answer,
          confirmation: { ...answer.confirmation, choices },
        }),
      ).toThrow();
    }
  });

  it("decodes rename questions, alone, and rename answers on a resubmission", () => {
    const request = {
      kind: "restore_revision",
      operationId: "undo-1",
      target: { kind: "revision", selector },
      expectedLatest: selector,
    } as const;
    const question = {
      id: "rename/field/Todo/title",
      kind: "field",
      entity: "Todo",
      from: "title",
      options: [{ action: "rename", to: "name" }, { action: "unrelated" }],
    };
    const confirmation = {
      assessmentId: `aa2_b3:${"c".repeat(32)}`,
      reasons: [],
      renameQuestions: [question],
    };
    const projected = projectBrowserHistoryResultV1(
      request,
      served({ outcome: "confirmation-required", target: selector, confirmation }),
    );
    expect(projected).toEqual({
      revision: 2,
      outcome: "served",
      value: { kind: "restore", outcome: "confirmation-required", target: selector, confirmation },
    });
    // After the answers, misfits list with the answers taken.
    const answers = { [question.id]: { action: "rename", to: "name" } };
    const misfit = {
      id: "enum/Todo/status/archived",
      kind: "enum",
      entity: "Todo",
      field: "status",
      value: "archived",
      rows: 1,
      options: [{ action: "map-value", to: "open", rows: 1 }],
    };
    expect(
      parseRestoreConfirmationV1({
        ...confirmation,
        renameQuestions: undefined,
        misfits: [misfit],
        renames: answers,
      }),
    ).toEqual({
      assessmentId: confirmation.assessmentId,
      reasons: [],
      misfits: [misfit],
      renames: answers,
    });
    for (const invalid of [
      { ...confirmation, renameQuestions: [] },
      { ...confirmation, misfits: [misfit] },
      { ...confirmation, renameQuestions: [{ ...question, options: [{ action: "rename" }] }] },
      { ...confirmation, renameQuestions: [{ ...question, kind: "table" }] },
    ])
      expect(() => parseRestoreConfirmationV1(invalid)).toThrow();
    const answer = {
      ...request,
      confirmation: { assessmentId: confirmation.assessmentId, reasons: [], renames: answers },
    };
    expect(parseBrowserHistoryRequestV1(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
    for (const renames of [
      {},
      { [question.id]: { action: "rename" } },
      { [question.id]: { action: "unrelated", to: "name" } },
      { "enum/Todo/status/archived": { action: "unrelated" } },
    ]) {
      expect(() =>
        parseBrowserHistoryRequestV1({
          ...answer,
          confirmation: { ...answer.confirmation, renames },
        }),
      ).toThrow();
    }
  });

  it("validates a persisted restore continuation without loading the server grammar", () => {
    const request = {
      kind: "restore_revision",
      operationId: "restore-1",
      target: { kind: "view" },
      expectedLatest: selector,
      expectedSelection: {
        mode: "historical",
        generation: 2,
        target: selector,
        origin: { kind: "revision" },
      },
      confirmation: { assessmentId: `aa2_b3:${"c".repeat(32)}`, reasons: ["auth-effect"] },
    };
    expect(parseBrowserHistoryRequestV1(JSON.parse(JSON.stringify(request)))).toEqual(request);
    expect(() =>
      parseBrowserHistoryRequestV1({ ...request, target: { kind: "revision", selector } }),
    ).toThrow();
    // A person's restore always names the latest it was planned against.
    const { expectedLatest: _, ...unplanned } = request;
    expect(() => parseBrowserHistoryRequestV1(unplanned)).toThrow("expectedLatest");
    expect(() =>
      parseBrowserHistoryRequestV1({
        ...request,
        expectedLatest: { acceptedRevisionId: selector.acceptedRevisionId },
      }),
    ).toThrow();
    expect(() =>
      parseBrowserHistoryRequestV1({
        kind: "read_history",
        query: { kind: "source", selector, path: "src/App.tsx", limit: 1 },
      }),
    ).toThrow();
  });
});

describe("misfit list bounds", () => {
  const misfit = (index: number, width: number) => ({
    id: `enum/todo/status/v${String(index).padStart(3, "0")}`,
    kind: "enum",
    entity: "todo",
    field: "status",
    value: `v${"x".repeat(width)}`,
    rows: 1,
    options: [{ action: "delete-rows", rows: 1 }],
  });
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  it("decodes a list within the byte budget and refuses one byte over it", () => {
    // 100 misfits sized so the list is exactly the budget, then one byte wider.
    const base = Array.from({ length: 100 }, (_, index) => misfit(index, 0));
    const pad = HISTORY_SHAPE_MISFITS_MAX_BYTES - bytes(base);
    // Values are at most 1,024 bytes each, so the padding is spread 500 bytes a misfit.
    const fits = base.map((_, index) =>
      misfit(index, Math.max(0, Math.min(500, pad - index * 500))),
    );
    expect(bytes(fits)).toBe(HISTORY_SHAPE_MISFITS_MAX_BYTES);
    expect(parseHistoryShapeMisfitsV1(fits)).toEqual(fits);
    expect(() =>
      parseHistoryShapeMisfitsV1(fits.map((row, index) => (index === 99 ? misfit(99, 1) : row))),
    ).toThrow(`more than ${HISTORY_SHAPE_MISFITS_MAX_BYTES}`);
  });
});

describe("prefilled choices of a source-target confirmation", () => {
  const listed = [
    {
      id: "enum/todo/status/archived",
      kind: "enum" as const,
      entity: "todo",
      field: "status",
      value: "archived",
      rows: 3,
      options: [{ action: "delete-rows" as const, rows: 3 }],
    },
  ];
  const choice = { action: "delete-rows" };
  it("decodes choices keyed by listed misfit ids and refuses a stray key or an empty record", () => {
    expect(parseHistoryShapePrefilledChoicesV1({ [listed[0]!.id]: choice }, listed)).toEqual({
      [listed[0]!.id]: choice,
    });
    expect(() => parseHistoryShapePrefilledChoicesV1({ "enum/other/x/y": choice }, listed)).toThrow(
      "does not list",
    );
    expect(() =>
      parseHistoryShapePrefilledChoicesV1(
        { [listed[0]!.id]: choice, "enum/other/x/y": choice },
        listed,
      ),
    ).toThrow("does not list");
    // Beside no misfits every key is a stray one.
    expect(() => parseHistoryShapePrefilledChoicesV1({ [listed[0]!.id]: choice }, [])).toThrow();
    expect(() => parseHistoryShapePrefilledChoicesV1({}, listed)).toThrow();
    expect(() =>
      parseHistoryShapePrefilledChoicesV1({ [listed[0]!.id]: { action: "rename" } }, listed),
    ).toThrow();
  });
  it("is not a restore confirmation field: the restore parser leaves it out", () => {
    expect(
      parseRestoreConfirmationV1({
        assessmentId: `aa2_b3:${"c".repeat(32)}`,
        reasons: [],
        misfits: listed,
        prefilledChoices: { [listed[0]!.id]: choice },
      }),
    ).not.toHaveProperty("prefilledChoices");
  });
});
