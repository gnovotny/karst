/** Public domain schemas owned beside the corresponding result codecs. */
const ATTACHMENT_DIAGNOSTIC = {
  type: "object",
  properties: {
    code: { type: "string", pattern: "^KST_[A-Z0-9_]+$" },
    fault: { enum: ["user", "system"] },
    message: { type: "string" },
    repair: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        params: { type: "object", additionalProperties: true },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  required: ["code", "fault", "message", "repair"],
  additionalProperties: false,
};
const ATTACHMENT_SELECTOR = {
  type: "object",
  properties: { acceptedRevisionId: { type: "string" }, acceptedRecordId: { type: "string" } },
  required: ["acceptedRevisionId", "acceptedRecordId"],
  additionalProperties: false,
};
const ATTACHMENT_REVISION = { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" };
/** `read_programs` program `attachment`. */
const PROGRAM_ATTACHMENT_VIEW_SCHEMA_V1 = {
  type: "object",
  properties: {
    selectionId: { type: ["string", "null"] },
    declared: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            revisionId: ATTACHMENT_REVISION,
            contract: { type: "object", additionalProperties: true },
          },
          required: ["revisionId", "contract"],
          additionalProperties: false,
        },
      ],
    },
    attached: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            revisionId: ATTACHMENT_REVISION,
            isHead: { type: "boolean" },
            state: { enum: ["running", "pending", "suspended"] },
            expiresAt: { type: ["string", "null"] },
            qualifiedAt: { anyOf: [{ type: "null" }, ATTACHMENT_SELECTOR] },
            diagnostics: { type: "array", items: ATTACHMENT_DIAGNOSTIC },
            offer: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  properties: {
                    expectedSelectionId: { type: "string" },
                    expectedRevisionId: ATTACHMENT_REVISION,
                    remedy: { enum: ["requalify", "revise"] },
                    headRevisionId: { anyOf: [{ type: "null" }, ATTACHMENT_REVISION] },
                    base: {
                      type: "object",
                      properties: {
                        acceptedRevisionId: { type: "string" },
                        acceptedRecordId: { type: "string" },
                        rosterId: { type: "string" },
                      },
                      required: ["acceptedRevisionId", "acceptedRecordId", "rosterId"],
                      additionalProperties: false,
                    },
                    changes: {
                      type: "array",
                      items: { type: "object", additionalProperties: true },
                    },
                  },
                  required: [
                    "expectedSelectionId",
                    "expectedRevisionId",
                    "remedy",
                    "headRevisionId",
                    "base",
                    "changes",
                  ],
                  additionalProperties: false,
                },
              ],
            },
          },
          required: [
            "revisionId",
            "isHead",
            "state",
            "expiresAt",
            "qualifiedAt",
            "diagnostics",
            "offer",
          ],
          additionalProperties: false,
        },
      ],
    },
    pages: {
      anyOf: [
        {
          type: "object",
          properties: { status: { const: "unknown" } },
          required: ["status"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            status: { const: "reported" },
            clients: { type: "integer", minimum: 0 },
            running: { type: "integer", minimum: 0 },
            failing: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  phase: { type: "string" },
                  cause: { type: "string" },
                  owners: { type: "integer", minimum: 0 },
                  code: { type: "string" },
                },
                required: ["phase", "cause", "owners", "code"],
                additionalProperties: false,
              },
            },
            draining: { type: "integer", minimum: 0 },
          },
          required: ["status", "clients", "running", "failing", "draining"],
          additionalProperties: false,
        },
      ],
    },
  },
  required: ["selectionId", "declared", "attached", "pages"],
  additionalProperties: false,
};
/** `read_programs` list `attachments`: the project's attachment summary. */
const PROGRAM_ATTACHMENT_SUMMARY_SCHEMA_V1 = {
  type: "object",
  properties: {
    selectionId: { type: ["string", "null"] },
    hooks: {
      type: "object",
      properties: {
        running: { type: "boolean" },
        configured: { type: ["boolean", "null"] },
        restartRequired: { type: "boolean" },
      },
      required: ["running", "configured", "restartRequired"],
      additionalProperties: false,
    },
    bulkRepair: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            expectedSelectionId: { type: "string" },
            programIds: { type: "array", items: { type: "string" } },
          },
          required: ["expectedSelectionId", "programIds"],
          additionalProperties: false,
        },
      ],
    },
    diagnostics: { type: "array", items: ATTACHMENT_DIAGNOSTIC },
  },
  required: ["selectionId", "hooks", "bulkRepair", "diagnostics"],
  additionalProperties: false,
};
const PROGRAM_MOUNT_TARGETS_SCHEMA_V1 = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 128 },
      modulePath: { type: "string" },
      propsExpression: { type: ["string", "null"] },
      programId: {
        anyOf: [
          { type: "null" },
          { type: "string", pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$", maxLength: 64 },
        ],
      },
    },
    required: ["name", "modulePath", "propsExpression", "programId"],
    additionalProperties: false,
  },
};
export const PROGRAM_READ_RESPONSE_SCHEMA_V1 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        revision: { const: 1 },
        outcome: { const: "refused" },
        diagnostics: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" }, minItems: 1 },
      },
      required: ["revision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        revision: { const: 1 },
        outcome: { const: "served" },
        value: {
          anyOf: [
            {
              type: "object",
              properties: {
                kind: { const: "list" },
                programs: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      programId: {
                        type: "string",
                        minLength: 1,
                        maxLength: 64,
                        pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
                      },
                      head: {
                        anyOf: [
                          { type: "null" },
                          { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
                        ],
                      },
                      generation: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: {
                              reservation: {
                                anyOf: [
                                  { type: "null" },
                                  { const: "pending" },
                                  { const: "fulfilled" },
                                  { const: "unfulfilled" },
                                ],
                              },
                              run: { anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_22" }] },
                            },
                            required: ["reservation", "run"],
                            additionalProperties: false,
                          },
                        ],
                      },
                      persistence: { enum: ["ephemeral", "durable"] },
                      generationUnavailable: {
                        type: "object",
                        properties: {
                          code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
                          fault: { enum: ["user", "system"] },
                          message: { type: "string" },
                          repair: {
                            type: "object",
                            properties: {
                              id: { type: "string", minLength: 1 },
                              params: { $ref: "#/$defs/Object_31" },
                            },
                            required: ["id"],
                            additionalProperties: false,
                          },
                        },
                        required: ["code", "fault", "message", "repair"],
                        additionalProperties: false,
                      },
                    },
                    required: ["programId", "head", "persistence", "generation"],
                    additionalProperties: false,
                  },
                },
                unreadable: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
                      fault: { enum: ["user", "system"] },
                      message: { type: "string" },
                      repair: {
                        type: "object",
                        properties: {
                          id: { type: "string", minLength: 1 },
                          params: { type: "object", properties: {}, additionalProperties: true },
                        },
                        required: ["id"],
                        additionalProperties: false,
                      },
                    },
                    required: ["code", "fault", "message", "repair"],
                    additionalProperties: false,
                  },
                },
                attachments: PROGRAM_ATTACHMENT_SUMMARY_SCHEMA_V1,
                mounts: PROGRAM_MOUNT_TARGETS_SCHEMA_V1,
              },
              required: ["kind", "programs", "unreadable"],
              additionalProperties: false,
            },
            { $ref: "#/$defs/Object_34" },
            {
              type: "object",
              properties: {
                kind: { const: "history" },
                programId: {
                  type: "string",
                  minLength: 1,
                  maxLength: 64,
                  pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
                },
                head: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
                revisions: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      revisionId: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
                      baseRevisionId: {
                        anyOf: [
                          { type: "null" },
                          { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
                        ],
                      },
                      paths: {
                        type: "array",
                        items: { type: "string", minLength: 1 },
                        uniqueItems: true,
                      },
                    },
                    required: ["revisionId", "baseRevisionId", "paths"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["kind", "programId", "head", "revisions"],
              additionalProperties: false,
            },
            { $ref: "#/$defs/Object_47" },
            {
              type: "object",
              properties: {
                kind: { const: "refused" },
                programId: {
                  type: "string",
                  minLength: 1,
                  maxLength: 64,
                  pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
                },
                diagnostics: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
                      fault: { enum: ["user", "system"] },
                      message: { type: "string" },
                      repair: {
                        type: "object",
                        properties: {
                          id: { type: "string", minLength: 1 },
                          params: { type: "object", properties: {}, additionalProperties: true },
                        },
                        required: ["id"],
                        additionalProperties: false,
                      },
                    },
                    required: ["code", "fault", "message", "repair"],
                    additionalProperties: false,
                  },
                  minItems: 1,
                },
              },
              required: ["kind", "programId", "diagnostics"],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ["revision", "outcome", "value"],
      additionalProperties: false,
    },
  ],
  $defs: {
    GateDiagnostic_4: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        fault: { $ref: "#/$defs/Object_5" },
        message: { type: "string" },
        node: { type: "string" },
        file: { type: "string" },
        line: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        col: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        expected: { type: "string" },
        actual: { type: "string" },
        tsCode: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        params: { $ref: "#/$defs/Object_8" },
        repair: { $ref: "#/$defs/Object_10" },
      },
      required: ["code", "fault", "message"],
      additionalProperties: false,
    },
    Object_5: { enum: ["user", "system"] },
    Object_8: { $ref: "#/$defs/Record_9" },
    Record_9: { type: "object", properties: {}, additionalProperties: true },
    Object_10: { $ref: "#/$defs/Object_11" },
    Object_11: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { $ref: "#/$defs/Object_8" } },
      required: ["id"],
      additionalProperties: false,
    },
    Object_22: {
      type: "object",
      properties: {
        origin: { $ref: "#/$defs/Object_23" },
        status: { $ref: "#/$defs/Object_24" },
        submissions: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        startedAt: { type: "string" },
        settledAt: { anyOf: [{ type: "null" }, { type: "string" }] },
        settledRevisionId: {
          anyOf: [{ type: "null" }, { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" }],
        },
        diagnostics: { $ref: "#/$defs/ReadonlyArray_26" },
      },
      required: [
        "origin",
        "status",
        "submissions",
        "startedAt",
        "settledAt",
        "settledRevisionId",
        "diagnostics",
      ],
      additionalProperties: false,
    },
    Object_23: { enum: ["application", "helm-repair"] },
    Object_24: { enum: ["running", "settled", "exhausted", "cancelled", "interrupted", "failed"] },
    ReadonlyArray_26: { type: "array", items: { $ref: "#/$defs/Object_27" } },
    Object_27: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        reason: { type: "string" },
      },
      required: ["code"],
      additionalProperties: false,
    },
    Object_31: { $ref: "#/$defs/Readonly_32" },
    Readonly_32: { type: "object", properties: {}, additionalProperties: true },
    Object_34: {
      type: "object",
      properties: {
        kind: { const: "program" },
        status: { anyOf: [{ type: "null" }, { $ref: "#/$defs/ProgramStatusV1_36" }] },
        programId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
        },
        head: { anyOf: [{ type: "null" }, { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" }] },
        generation: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/ProgramGenerationV1_19" }],
        },
        persistence: { enum: ["ephemeral", "durable"] },
        runningRevisions: {
          type: "array",
          items: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
          uniqueItems: true,
        },
        generationUnavailable: { $ref: "#/$defs/Object_28" },
        attachment: PROGRAM_ATTACHMENT_VIEW_SCHEMA_V1,
      },
      required: [
        "kind",
        "status",
        "programId",
        "head",
        "persistence",
        "generation",
        "runningRevisions",
      ],
      additionalProperties: false,
    },
    ProgramStatusV1_36: {
      type: "object",
      properties: {
        eligibility: { $ref: "#/$defs/Object_37" },
        compatibility: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/ProgramCompatibilityV1_39" }],
        },
        suspension: { anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_42" }] },
        diagnostics: { $ref: "#/$defs/ReadonlyArray_33" },
      },
      required: ["eligibility", "compatibility", "suspension", "diagnostics"],
      additionalProperties: false,
    },
    Object_37: { enum: ["pending", "eligible", "suspended"] },
    ProgramCompatibilityV1_39: {
      type: "object",
      properties: {
        verdict: { $ref: "#/$defs/Object_40" },
        diagnostics: { $ref: "#/$defs/ReadonlyArray_33" },
      },
      required: ["verdict", "diagnostics"],
      additionalProperties: false,
    },
    Object_40: { enum: ["suspended", "qualified"] },
    ReadonlyArray_33: { type: "array", items: { $ref: "#/$defs/ProgramDiagnosticV1_29" } },
    ProgramDiagnosticV1_29: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        fault: { $ref: "#/$defs/Object_5" },
        message: { type: "string" },
        repair: { $ref: "#/$defs/Object_30" },
      },
      required: ["code", "fault", "message", "repair"],
      additionalProperties: false,
    },
    Object_30: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { $ref: "#/$defs/Object_31" } },
      required: ["id"],
      additionalProperties: false,
    },
    Object_42: {
      type: "object",
      properties: {
        revisionId: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
        diagnostics: { $ref: "#/$defs/ReadonlyArray_33" },
      },
      required: ["revisionId", "diagnostics"],
      additionalProperties: false,
    },
    ProgramGenerationV1_19: {
      type: "object",
      properties: {
        reservation: {
          anyOf: [
            { type: "null" },
            { const: "pending" },
            { const: "fulfilled" },
            { const: "unfulfilled" },
          ],
        },
        run: { anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_22" }] },
      },
      required: ["reservation", "run"],
      additionalProperties: false,
    },
    Object_28: { $ref: "#/$defs/ProgramDiagnosticV1_29" },
    Object_47: {
      type: "object",
      properties: {
        kind: { const: "source" },
        programId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
        },
        revisionId: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
        isHead: { type: "boolean" },
        files: { $ref: "#/$defs/ReadonlyArray_48" },
      },
      required: ["kind", "programId", "revisionId", "isHead", "files"],
      additionalProperties: false,
    },
    ReadonlyArray_48: { type: "array", items: { $ref: "#/$defs/ProgramSourceFileV1_49" } },
    ProgramSourceFileV1_49: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, maxLength: 512 },
        source: { type: "string" },
      },
      required: ["path", "source"],
      additionalProperties: false,
    },
  },
} as const;

export const PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        revision: { const: 1 },
        outcome: { const: "refused" },
        diagnostics: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" }, minItems: 1 },
      },
      required: ["revision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        revision: { const: 1 },
        outcome: { const: "served" },
        value: {
          anyOf: [
            { $ref: "#/$defs/Object_14" },
            {
              type: "object",
              properties: {
                kind: { const: "refused" },
                programId: {
                  type: "string",
                  minLength: 1,
                  maxLength: 64,
                  pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
                },
                currentHead: {
                  anyOf: [{ type: "null" }, { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" }],
                },
                diagnostics: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
                      fault: { enum: ["user", "system"] },
                      message: { type: "string" },
                      repair: {
                        type: "object",
                        properties: {
                          id: { type: "string", minLength: 1 },
                          params: { type: "object", properties: {}, additionalProperties: true },
                        },
                        required: ["id"],
                        additionalProperties: false,
                      },
                    },
                    required: ["code", "fault", "message", "repair"],
                    additionalProperties: false,
                  },
                  minItems: 1,
                },
              },
              required: ["kind", "programId", "diagnostics"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "unsettled" },
                programId: {
                  type: "string",
                  minLength: 1,
                  maxLength: 64,
                  pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
                },
                diagnostics: {
                  type: "array",
                  items: [
                    {
                      type: "object",
                      properties: {
                        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
                        fault: { enum: ["user", "system"] },
                        message: { type: "string" },
                        repair: {
                          type: "object",
                          properties: {
                            id: { type: "string", minLength: 1 },
                            params: { type: "object", properties: {}, additionalProperties: true },
                          },
                          required: ["id"],
                          additionalProperties: false,
                        },
                      },
                      required: ["code", "fault", "message", "repair"],
                      additionalProperties: false,
                    },
                  ],
                  minItems: 1,
                  maxItems: 1,
                  additionalItems: false,
                },
              },
              required: ["kind", "programId", "diagnostics"],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ["revision", "outcome", "value"],
      additionalProperties: false,
    },
  ],
  $defs: {
    GateDiagnostic_4: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        fault: { $ref: "#/$defs/Object_5" },
        message: { type: "string" },
        node: { type: "string" },
        file: { type: "string" },
        line: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        col: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        expected: { type: "string" },
        actual: { type: "string" },
        tsCode: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        params: { $ref: "#/$defs/Object_8" },
        repair: { $ref: "#/$defs/Object_10" },
      },
      required: ["code", "fault", "message"],
      additionalProperties: false,
    },
    Object_5: { enum: ["user", "system"] },
    Object_8: { $ref: "#/$defs/Record_9" },
    Record_9: { type: "object", properties: {}, additionalProperties: true },
    Object_10: { $ref: "#/$defs/Object_11" },
    Object_11: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { $ref: "#/$defs/Object_8" } },
      required: ["id"],
      additionalProperties: false,
    },
    Object_14: {
      type: "object",
      properties: {
        kind: { const: "saved" },
        programId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
        },
        revisionId: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
        baseRevisionId: {
          anyOf: [{ type: "null" }, { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" }],
        },
        head: { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" },
        isHead: { type: "boolean" },
        resumed: { type: "boolean" },
        paths: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        compatibility: { $ref: "#/$defs/ProgramCompatibilityV1_17" },
      },
      required: [
        "kind",
        "programId",
        "revisionId",
        "baseRevisionId",
        "head",
        "isHead",
        "resumed",
        "paths",
        "compatibility",
      ],
      additionalProperties: false,
    },
    ProgramCompatibilityV1_17: {
      type: "object",
      properties: {
        verdict: { $ref: "#/$defs/Object_18" },
        diagnostics: { $ref: "#/$defs/ReadonlyArray_19" },
      },
      required: ["verdict", "diagnostics"],
      additionalProperties: false,
    },
    Object_18: { enum: ["suspended", "qualified"] },
    ReadonlyArray_19: { type: "array", items: { $ref: "#/$defs/ProgramDiagnosticV1_20" } },
    ProgramDiagnosticV1_20: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        fault: { $ref: "#/$defs/Object_5" },
        message: { type: "string" },
        repair: { $ref: "#/$defs/Object_21" },
      },
      required: ["code", "fault", "message", "repair"],
      additionalProperties: false,
    },
    Object_21: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { $ref: "#/$defs/Object_22" } },
      required: ["id"],
      additionalProperties: false,
    },
    Object_22: { $ref: "#/$defs/Readonly_23" },
    Readonly_23: { type: "object", properties: {}, additionalProperties: true },
  },
} as const;
