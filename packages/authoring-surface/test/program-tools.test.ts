import { describe, expect, it, vi } from "vitest";

import {
  CORE_AUTHORING_TOOL_NAMES_V1,
  CORE_REQUEST_ARMS_V1,
  createCoreAuthoringSurfaceDefinition,
} from "../src/agent-protocol-core.js";
import type { ProtocolHost } from "../src/final-protocol-host.js";
import {
  PROGRAM_SAVE_INPUT_SCHEMA_V1,
  PROGRAM_SAVE_TOOL_NAME_V1,
  PROGRAM_TOOL_NAMES_V1,
  ownProgramReadResultV1,
  ownProgramSubmitResultV1,
  parseProgramReadV1,
  parseProgramRestoreV1,
  parseProgramSaveV1,
  type ProgramHostRequestV1,
  type ProgramHostResultV1,
} from "../src/program-contract.js";
import { preCapabilityProjection } from "../src/serving.js";
import type { ToolInvocationContextV1 } from "../src/tool-invocation-context-v1.js";
import {
  ownSourceTargetRequestV1,
  ownCallerSourceTargetBasisV1,
} from "../src/source-target-contract.js";

const HEAD = `mpr1_b3:${"a".repeat(32)}`;
const NEXT = `mpr1_b3:${"b".repeat(32)}`;
const FILES = [
  {
    path: "karst-programs/orders/Main.tsx",
    source: "export function Main() { return <p>x</p>; }\n",
  },
];
const context: ToolInvocationContextV1 = {
  revision: 1,
  invocationId: `ati1_b3:${"c".repeat(32)}`,
  transport: "mcp",
  attachment: { revision: 1, client: "pi", key: "session-7" },
};

const SAVED = {
  kind: "saved",
  programId: "orders",
  revisionId: NEXT,
  baseRevisionId: HEAD,
  head: NEXT,
  isHead: true,
  resumed: false,
  paths: ["karst-programs/orders/Main.tsx"],
  compatibility: { verdict: "qualified", diagnostics: [] },
};

function surfaceWith(answer: (request: ProgramHostRequestV1) => unknown) {
  const programs = vi.fn(
    async (request: ProgramHostRequestV1) => answer(request) as ProgramHostResultV1,
  );
  const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
    programs,
  } as unknown as ProtocolHost);
  return { surface, programs };
}

function refusal(response: unknown): {
  code: string;
  message: string;
  fault: string;
  repair: unknown;
} {
  expect(response).toMatchObject({ revision: 1, outcome: "refused" });
  return (
    response as { diagnostics: { code: string; message: string; fault: string; repair: unknown }[] }
  ).diagnostics[0]!;
}

describe("Program tool codecs", () => {
  it("serves named mount targets and admits a named ephemeral create without caller-minted IDs", async () => {
    const mounts = [
      {
        name: "refund:42",
        modulePath: "src/ActionPanel.tsx",
        propsExpression: "{ order, onDone }",
        programId: null,
      },
      {
        name: "dashboard",
        modulePath: "src/App.tsx",
        propsExpression: null,
        programId: "dashboard-1234",
      },
    ];
    const answer = { kind: "list", programs: [], unreadable: [], mounts };
    expect(
      await surfaceWith(() => answer).surface.call(
        "read_programs",
        { query: { kind: "list" } },
        context,
      ),
    ).toEqual({ revision: 1, outcome: "served", value: answer });
    const target = ownSourceTargetRequestV1({ kind: "program", name: "refund:42" });
    expect(target).toEqual({ kind: "program", name: "refund:42" });
    expect(
      ownCallerSourceTargetBasisV1(
        { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
        target,
      ),
    ).toMatchObject({ intent: "create", persistence: "ephemeral" });
    for (const name of ["", "é".repeat(65), 42]) {
      expect(() => ownSourceTargetRequestV1({ kind: "program", name })).toThrow(TypeError);
    }
    expect(ownSourceTargetRequestV1({ kind: "program", name: "é".repeat(64) })).toHaveProperty(
      "name",
      "é".repeat(64),
    );
    expect(() =>
      ownSourceTargetRequestV1({
        kind: "program",
        name: "dashboard",
        programId: "dashboard",
      }),
    ).toThrow(TypeError);
  });

  it("decodes the read and restore tools exactly", () => {
    expect(parseProgramReadV1({ query: { kind: "list" } })).toEqual({
      kind: "read",
      query: { kind: "list" },
    });
    expect(
      parseProgramReadV1({
        query: { kind: "source", programId: "orders", revisionId: HEAD },
      }),
    ).toEqual({ kind: "read", query: { kind: "source", programId: "orders", revisionId: HEAD } });
    expect(
      parseProgramRestoreV1({ programId: "orders", revisionId: HEAD, expectedHead: NEXT }),
    ).toEqual({ kind: "restore", programId: "orders", revisionId: HEAD, expectedHead: NEXT });
  });

  it.each([
    [
      "an unknown field",
      { programId: "orders", revisionId: HEAD, expectedHead: NEXT, scope: "user" },
      /unknown field scope/,
    ],
    ["a missing expected head", { programId: "orders", revisionId: HEAD }, /missing expectedHead/],
    [
      "a non-slug program id",
      { programId: "Orders", revisionId: HEAD, expectedHead: NEXT },
      /programId must be a lowercase kebab-case slug/,
    ],
    [
      "a malformed head",
      { programId: "orders", revisionId: HEAD, expectedHead: "head" },
      /expectedHead must be an exact revision id/,
    ],
  ])("refuses restore with %s before the host", async (_name, args, message) => {
    const { surface, programs } = surfaceWith(() => SAVED);
    const diagnostic = refusal(await surface.call("restore_program", args, context));
    expect(diagnostic.code).toBe("KST_PROJECT_CHANGE_INVALID");
    expect(diagnostic.message).toMatch(message);
    expect(programs).not.toHaveBeenCalled();
  });

  it("decodes save_program exactly and owns its submit answers", () => {
    expect(PROGRAM_SAVE_TOOL_NAME_V1).toBe("save_program");
    expect(PROGRAM_SAVE_INPUT_SCHEMA_V1).toMatchObject({
      required: ["programId", "expectedHead"],
      additionalProperties: false,
    });
    expect(parseProgramSaveV1({ programId: "unsaved-7f3a9c", expectedHead: HEAD })).toEqual({
      kind: "save",
      programId: "unsaved-7f3a9c",
      expectedHead: HEAD,
    });
    for (const [args, message] of [
      [{ programId: "unsaved-7f3a9c" }, /missing expectedHead/],
      [
        { programId: "unsaved-7f3a9c", expectedHead: HEAD, persistence: "durable" },
        /unknown field persistence/,
      ],
      [
        { programId: "unsaved-7f3a9c", expectedHead: "head" },
        /expectedHead must be an exact revision id/,
      ],
    ] as const)
      expect(() => parseProgramSaveV1(args)).toThrow(message);
    // Saved under the unchanged head; a retry that durable state already holds is resumed.
    const saved = {
      ...SAVED,
      programId: "unsaved-7f3a9c",
      revisionId: HEAD,
      baseRevisionId: null,
      head: HEAD,
      resumed: true,
    };
    expect(ownProgramSubmitResultV1(saved)).toEqual(saved);
    for (const diagnostic of [
      {
        code: "KST_PROGRAM_ENDED",
        fault: "user",
        message: "ended",
        repair: {
          id: "generate-fresh-program",
          params: { reason: "restart", programId: "unsaved-7f3a9c" },
        },
      },
      {
        code: "KST_PROGRAM_SAVE_REFUSED",
        fault: "user",
        message: "incompatible",
        repair: {
          id: "resolve-program-save",
          params: { reason: "incompatible", programId: "unsaved-7f3a9c", settledHead: HEAD },
        },
      },
    ]) {
      const refused = { kind: "refused", programId: "unsaved-7f3a9c", diagnostics: [diagnostic] };
      expect(ownProgramSubmitResultV1(refused)).toEqual(refused);
    }
  });

  it("refuses read queries that are not exact", async () => {
    const { surface, programs } = surfaceWith(() => ({
      kind: "list",
      programs: [],
      unreadable: [],
    }));
    for (const query of [
      { kind: "list", programId: "orders" },
      { kind: "program" },
      { kind: "revisions", programId: "orders" },
    ]) {
      expect(refusal(await surface.call("read_programs", { query }, context)).code).toBe(
        "KST_PROJECT_CHANGE_INVALID",
      );
    }
    expect(programs).not.toHaveBeenCalled();
  });
});

describe("Program core tools", () => {
  it("are core tools with object request roots", () => {
    for (const name of PROGRAM_TOOL_NAMES_V1) {
      expect(CORE_AUTHORING_TOOL_NAMES_V1).toContain(name);
      expect(CORE_REQUEST_ARMS_V1[name][0]).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
    }
    const specs = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).toolSpecs.map(
      (spec) => spec.name,
    );
    expect(specs).toEqual(expect.arrayContaining([...PROGRAM_TOOL_NAMES_V1]));
  });

  it("forwards the private attachment to the host and serves its owned answer", async () => {
    const { surface, programs } = surfaceWith(() => SAVED);
    const response = await surface.call(
      "restore_program",
      { programId: "orders", revisionId: HEAD, expectedHead: NEXT },
      context,
    );
    expect(response).toEqual({ revision: 1, outcome: "served", value: SAVED });
    expect(programs).toHaveBeenCalledWith({
      request: { kind: "restore", programId: "orders", revisionId: HEAD, expectedHead: NEXT },
      attachment: context.attachment,
    });
  });

  it("serves a coded refusal as data and keeps the producer's repair", async () => {
    const refused = {
      kind: "refused",
      programId: "orders",
      diagnostics: [
        {
          code: "KST_PROGRAM_IMPORT_NOT_BINDABLE",
          fault: "user",
          message: "node builtin",
          repair: { id: "remove-program-import", params: { reason: "node-builtin" } },
        },
      ],
    };
    const { surface } = surfaceWith(() => refused);
    expect(
      await surface.call(
        "restore_program",
        { programId: "orders", revisionId: HEAD, expectedHead: NEXT },
        context,
      ),
    ).toEqual({ revision: 1, outcome: "served", value: refused });
  });

  it("refuses an answer the contract does not own instead of serving it", async () => {
    for (const answer of [
      { ...SAVED, selector: {} },
      { kind: "refused", programId: "orders", diagnostics: [] },
      {
        kind: "refused",
        programId: "orders",
        diagnostics: [
          { code: "KST_TEST_UNKNOWN", fault: "user", message: "", repair: { id: "x" } },
        ],
      },
      {
        kind: "unsettled",
        programId: "orders",
        diagnostics: [
          { code: "KST_PROGRAM_HEAD_CONFLICT", fault: "user", message: "", repair: { id: "x" } },
        ],
      },
    ]) {
      const { surface } = surfaceWith(() => answer);
      const diagnostic = refusal(
        await surface.call(
          "restore_program",
          { programId: "orders", revisionId: HEAD, expectedHead: NEXT },
          context,
        ),
      );
      expect(diagnostic.code).toBe("KST_INTERNAL_FAULT");
    }
  });

  it("answers reads only for the program asked about", () => {
    const query = {
      kind: "source" as const,
      programId: "orders",
      revisionId: HEAD as `mpr1_b3:${string}`,
    };
    const source = {
      kind: "source",
      programId: "orders",
      revisionId: HEAD,
      isHead: false,
      files: FILES,
    };
    expect(ownProgramReadResultV1(query, source)).toEqual(source);
    expect(() => ownProgramReadResultV1(query, { ...source, revisionId: NEXT })).toThrow(
      /another revision/,
    );
    expect(() => ownProgramReadResultV1({ kind: "history", programId: "orders" }, source)).toThrow(
      /does not answer/,
    );
    expect(() =>
      ownProgramSubmitResultV1({
        ...SAVED,
        compatibility: {
          verdict: "qualified",
          diagnostics: [
            {
              code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
              fault: "user",
              message: "",
              repair: { id: "resubmit-program" },
            },
          ],
        },
      }),
    ).toThrow(/diagnostics exactly when suspended/);
  });

  it("asks for a retry without a ready project session", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface(
      {} as ProtocolHost,
    );
    expect(
      refusal(await surface.call("read_programs", { query: { kind: "list" } }, context)),
    ).toMatchObject({
      code: "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE",
      fault: "system",
      repair: { id: "retry-after", params: { reason: "program-service-unavailable" } },
    });
  });

  it("owns generation views exactly", () => {
    const run = {
      origin: "application",
      status: "settled",
      submissions: 1,
      startedAt: "t0",
      settledAt: "t1",
      settledRevisionId: HEAD,
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT", reason: "stale" }],
    };
    const row = {
      programId: "orders",
      head: HEAD,
      persistence: "durable",
      generation: { reservation: "fulfilled", run },
    };
    const unavailable = {
      code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
      fault: "system",
      message: "x",
      repair: {
        id: "report-system-fault",
        params: { reason: "record-malformed", programId: "orders", file: null },
      },
    };
    const list = {
      kind: "list",
      programs: [
        row,
        {
          programId: "other",
          head: null,
          persistence: "ephemeral",
          generation: null,
          generationUnavailable: unavailable,
        },
      ],
      unreadable: [
        {
          ...unavailable,
          repair: {
            ...unavailable.repair,
            params: { reason: "record-malformed", programId: null, file: "%.json" },
          },
        },
      ],
    };
    expect(ownProgramReadResultV1({ kind: "list" }, list)).toEqual(list);
    const listWith = (generation: unknown) => ({
      kind: "list",
      programs: [{ ...row, generation }],
      unreadable: [],
    });
    expect(() =>
      ownProgramReadResultV1(
        { kind: "list" },
        listWith({ reservation: "fulfilled", run: { ...run, settledRevisionId: "rev-1" } }),
      ),
    ).toThrow(/settledRevisionId must be an exact revision id/);
    expect(() =>
      ownProgramReadResultV1(
        { kind: "list" },
        listWith({
          reservation: "fulfilled",
          run: { ...run, diagnostics: [{ code: "KST_TEST_UNKNOWN" }] },
        }),
      ),
    ).toThrow(/KST_TEST_UNKNOWN is not a registered diagnostic/);
    expect(() =>
      ownProgramReadResultV1(
        { kind: "list" },
        {
          kind: "list",
          programs: [{ ...row, generationUnavailable: unavailable }],
          unreadable: [],
        },
      ),
    ).toThrow(/has generation and generationUnavailable/);
    // Every row says whether it is saved.
    expect(() =>
      ownProgramReadResultV1(
        { kind: "list" },
        { kind: "list", programs: [{ ...row, persistence: undefined }], unreadable: [] },
      ),
    ).toThrow(/persistence must be ephemeral or durable/);
    expect(() =>
      ownProgramReadResultV1(
        { kind: "list" },
        { kind: "list", programs: [{ ...row, persistence: "kept" }], unreadable: [] },
      ),
    ).toThrow(/persistence must be ephemeral or durable/);
  });

  it("owns a program read's persistence and running revisions", () => {
    const OTHER = `mpr1_b3:${"b".repeat(32)}`;
    const program = {
      kind: "program",
      programId: "report-0123456789abcdef",
      head: HEAD,
      persistence: "ephemeral",
      generation: null,
      status: null,
      runningRevisions: [HEAD, OTHER],
    };
    const query = { kind: "program", programId: "report-0123456789abcdef" } as const;
    expect(ownProgramReadResultV1(query, program)).toEqual(program);
    expect(ownProgramReadResultV1(query, { ...program, runningRevisions: [] })).toEqual({
      ...program,
      runningRevisions: [],
    });
    expect(() =>
      ownProgramReadResultV1(query, { ...program, runningRevisions: [HEAD, HEAD] }),
    ).toThrow(/repeats a revision/);
    expect(() =>
      ownProgramReadResultV1(query, { ...program, runningRevisions: ["rev-1"] }),
    ).toThrow(/runningRevisions\[0\]/);
    expect(() =>
      ownProgramReadResultV1(query, { ...program, runningRevisions: undefined }),
    ).toThrow(/runningRevisions must be an array/);
  });

  it("refuses repair params that are not JSON instead of dropping them", () => {
    const refused = (params: unknown) => ({
      kind: "refused",
      programId: "orders",
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          fault: "user",
          message: "",
          repair: { id: "refresh-program-head", params },
        },
      ],
    });
    expect(
      ownProgramSubmitResultV1(
        refused({ reason: "stale", currentHead: null, nested: [1, "a", true] }),
      ),
    ).toEqual(refused({ reason: "stale", currentHead: null, nested: [1, "a", true] }));
    for (const params of [
      { reason: undefined },
      { at: () => 1 },
      { n: Number.NaN },
      { when: new Date(0) },
      { list: [1n] },
    ]) {
      expect(() => ownProgramSubmitResultV1(refused(params))).toThrow(
        /must be (JSON|a finite number)/,
      );
    }
  });
});

describe("attach_program and attachment inspection", () => {
  const SELECTION = `aes1_b3:${"e".repeat(32)}`;
  const NEXT_SELECTION = `aes1_b3:${"f".repeat(32)}`;
  const stale = {
    code: "KST_ATTACHMENT_REQUEST_STALE",
    fault: "user",
    message: "stale",
    repair: {
      id: "refresh-attachment-selection",
      params: { reason: "stale-selection", programId: "orders" },
    },
  };
  function attachSurface(answer: (request: unknown) => unknown) {
    const attachedPrograms = vi.fn(async (request: unknown) => answer(request));
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection(), undefined, {
      attachedPrograms: true,
    }).createSurface({ attachedPrograms } as unknown as ProtocolHost);
    return { surface, attachedPrograms };
  }

  it("decodes each action exactly and serves the owned answer", async () => {
    const admitted = {
      action: "attach",
      programId: "orders",
      outcome: "admitted",
      selectionId: NEXT_SELECTION,
      diagnostics: [],
    };
    const { surface, attachedPrograms } = attachSurface(() => admitted);
    expect(
      await surface.call(
        "attach_program",
        {
          action: "attach",
          programId: "orders",
          expectedSelectionId: SELECTION,
          expectedRevisionId: HEAD,
          expiresAt: "2100-01-01T00:00:00.000Z",
        },
        context,
      ),
    ).toEqual({ revision: 1, outcome: "served", value: admitted });
    expect(attachedPrograms).toHaveBeenCalledWith({
      action: "attach",
      programId: "orders",
      expectedSelectionId: SELECTION,
      expectedRevisionId: HEAD,
      expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
    });
    for (const args of [
      { action: "repair", programId: "orders", expectedSelectionId: SELECTION },
      { action: "detach", programId: "orders", expectedSelectionId: SELECTION, expiresAt: null },
      { action: "repair-all", programId: "orders", expectedSelectionId: SELECTION },
      { action: "attach", programId: "orders", expectedSelectionId: "aes1_b3:x" },
      { action: "move", programId: "orders", expectedSelectionId: SELECTION },
    ])
      expect(refusal(await surface.call("attach_program", args, context)).code).toBe(
        "KST_PROJECT_CHANGE_INVALID",
      );
    expect(attachedPrograms).toHaveBeenCalledTimes(1);
  });

  it("serves a stale selection's refusal with its refresh repair and refuses answers it does not own", async () => {
    const refused = {
      action: "update",
      programId: "orders",
      outcome: "refused",
      selectionId: SELECTION,
      diagnostics: [stale],
    };
    expect(
      await attachSurface(() => refused).surface.call(
        "attach_program",
        { action: "update", programId: "orders", expectedSelectionId: SELECTION },
        context,
      ),
    ).toEqual({ revision: 1, outcome: "served", value: refused });
    for (const answer of [
      { ...refused, programId: "other" },
      { ...refused, diagnostics: [] },
      { ...refused, action: "attach" },
    ]) {
      expect(
        refusal(
          await attachSurface(() => answer).surface.call(
            "attach_program",
            { action: "update", programId: "orders", expectedSelectionId: SELECTION },
            context,
          ),
        ).code,
      ).toBe("KST_INTERNAL_FAULT");
    }
  });

  it("asks for a retry without a ready project session", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection(), undefined, {
      attachedPrograms: true,
    }).createSurface({} as ProtocolHost);
    expect(
      refusal(
        await surface.call(
          "attach_program",
          { action: "repair-all", expectedSelectionId: SELECTION },
          context,
        ),
      ),
    ).toMatchObject({
      code: "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE",
      repair: { id: "retry-after", params: { reason: "program-service-unavailable" } },
    });
  });

  it("owns the program attachment view and the list summary", () => {
    const base = {
      acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
    };
    const attachment = {
      selectionId: SELECTION,
      declared: {
        revisionId: HEAD,
        contract: {
          base,
          host: { container: { kind: "module", modulePath: "src/OrdersTable.tsx" }, siteId: "s1" },
          operations: [],
        },
      },
      attached: {
        revisionId: HEAD,
        isHead: true,
        state: "suspended",
        expiresAt: null,
        qualifiedAt: null,
        diagnostics: [stale],
        offer: {
          expectedSelectionId: SELECTION,
          expectedRevisionId: HEAD,
          remedy: "revise",
          headRevisionId: null,
          base: { ...base, rosterId: `b3:${"3".repeat(32)}` },
          changes: [{ kind: "anchor", reason: "removed" }],
        },
      },
      pages: { status: "unknown" },
    };
    const program = {
      kind: "program",
      programId: "orders",
      head: HEAD,
      persistence: "durable",
      generation: null,
      status: null,
      runningRevisions: [],
      attachment,
    };
    expect(ownProgramReadResultV1({ kind: "program", programId: "orders" }, program)).toEqual(
      program,
    );
    expect(() =>
      ownProgramReadResultV1({ kind: "program", programId: "orders" }, {
        ...program,
        attachment: { ...attachment, attached: { ...attachment.attached, state: "draining" } },
      } as never),
    ).toThrow(/state/);
    const reported = {
      ...program,
      attachment: {
        ...attachment,
        pages: {
          status: "reported",
          clients: 2,
          running: 1,
          draining: 3,
          failing: [
            {
              phase: "effect",
              cause: "TypeError",
              owners: 1,
              code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
            },
          ],
        },
      },
    };
    expect(ownProgramReadResultV1({ kind: "program", programId: "orders" }, reported)).toEqual(
      reported,
    );
    expect(() =>
      ownProgramReadResultV1({ kind: "program", programId: "orders" }, {
        ...reported,
        attachment: {
          ...reported.attachment,
          pages: { ...reported.attachment.pages, draining: true },
        },
      } as never),
    ).toThrow(/pages/);
    const summary = {
      selectionId: SELECTION,
      hooks: { running: false, configured: true, restartRequired: true },
      bulkRepair: { expectedSelectionId: SELECTION, programIds: ["orders"] },
      diagnostics: [],
    };
    const list = { kind: "list", programs: [], unreadable: [], attachments: summary };
    expect(ownProgramReadResultV1({ kind: "list" }, list)).toEqual(list);
  });
});
