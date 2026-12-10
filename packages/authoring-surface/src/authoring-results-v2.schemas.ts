/** Public domain schemas owned beside the corresponding result codecs. */
export const AUTHORING_MUTATION_RESULT_SCHEMA_V2 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        protocolRevision: { const: 2 },
        diagnostics: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              maxItems: 40,
            },
            omittedCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["items", "omittedCount"],
          additionalProperties: false,
        },
        outcome: { const: "accepted" },
        acceptedHead: {
          type: "object",
          properties: {
            sessionId: { type: "string", minLength: 1, maxLength: 256 },
            walEpoch: { type: "string", minLength: 1, maxLength: 256 },
            seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            normalizedProjectId: {
              type: "string",
              pattern: "^npr2_b3:[0-9a-f]{32}$",
              minLength: 1,
            },
          },
          required: ["sessionId", "walEpoch", "seq", "normalizedProjectId"],
          additionalProperties: false,
        },
        sourceChanged: { const: true },
        files: {
          type: "array",
          items: {
            anyOf: [
              {
                type: "object",
                properties: {
                  path: { type: "string", minLength: 1, maxLength: 512 },
                  state: { const: "present" },
                  contentHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
                },
                required: ["path", "state", "contentHash"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  path: { type: "string", minLength: 1, maxLength: 512 },
                  state: { const: "absent" },
                },
                required: ["path", "state"],
                additionalProperties: false,
              },
            ],
          },
          minItems: 1,
          maxItems: 64,
        },
        changed: {
          type: "object",
          properties: {
            created: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              maxItems: 64,
              uniqueItems: true,
            },
            updated: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              maxItems: 64,
              uniqueItems: true,
            },
            deleted: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              maxItems: 64,
              uniqueItems: true,
            },
          },
          required: ["created", "updated", "deleted"],
          additionalProperties: false,
        },
        sourceSynchronization: {
          anyOf: [
            {
              type: "object",
              properties: { kind: { const: "pending" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { kind: { const: "synchronized" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { kind: { const: "not-applicable" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "held" },
                diagnostic: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              },
              required: ["kind", "diagnostic"],
              additionalProperties: false,
            },
          ],
        },
        application: {
          anyOf: [
            {
              type: "object",
              properties: { kind: { const: "active" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { kind: { const: "inactive" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "unavailable" },
                diagnostic: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              },
              required: ["kind", "diagnostic"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "held" },
                diagnostic: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              },
              required: ["kind", "diagnostic"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { kind: { const: "none" } },
              required: ["kind"],
              additionalProperties: false,
            },
          ],
        },
        servedPromotion: {
          anyOf: [
            {
              type: "object",
              properties: { kind: { const: "served" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { kind: { const: "pending" } },
              required: ["kind"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "unavailable" },
                diagnostic: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              },
              required: ["kind", "diagnostic"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "held" },
                diagnostic: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              },
              required: ["kind", "diagnostic"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { kind: { const: "none" } },
              required: ["kind"],
              additionalProperties: false,
            },
          ],
        },
        sourceContext: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string", minLength: 1, maxLength: 512 },
              contentHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
              text: { type: "string" },
              coverage: {
                anyOf: [
                  {
                    type: "object",
                    properties: { kind: { const: "file" } },
                    required: ["kind"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    properties: {
                      kind: { const: "lines" },
                      startLine: { type: "integer", minimum: 1, maximum: 9007199254740991 },
                      endLine: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                      endOfFile: { type: "boolean" },
                    },
                    required: ["kind", "startLine", "endLine", "endOfFile"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    properties: {
                      kind: { const: "target" },
                      startByte: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                      endByte: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                    },
                    required: ["kind", "startByte", "endByte"],
                    additionalProperties: false,
                  },
                ],
              },
            },
            required: ["path", "contentHash", "text", "coverage"],
            additionalProperties: false,
          },
          maxItems: 64,
        },
        rewrittenPaths: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 512 },
          maxItems: 64,
          uniqueItems: true,
        },
        revisionAnnotation: { $ref: "#/$defs/RevisionAnnotationV1_49" },
      },
      required: [
        "protocolRevision",
        "diagnostics",
        "outcome",
        "acceptedHead",
        "sourceChanged",
        "files",
        "changed",
        "sourceSynchronization",
        "application",
        "servedPromotion",
      ],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        protocolRevision: { const: 2 },
        diagnostics: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              maxItems: 40,
            },
            omittedCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["items", "omittedCount"],
          additionalProperties: false,
        },
        outcome: { const: "unchanged" },
        acceptedHead: {
          type: "object",
          properties: {
            sessionId: { type: "string", minLength: 1, maxLength: 256 },
            walEpoch: { type: "string", minLength: 1, maxLength: 256 },
            seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            normalizedProjectId: {
              type: "string",
              pattern: "^npr2_b3:[0-9a-f]{32}$",
              minLength: 1,
            },
          },
          required: ["sessionId", "walEpoch", "seq", "normalizedProjectId"],
          additionalProperties: false,
        },
        sourceChanged: { const: false },
        files: {
          type: "array",
          items: {
            anyOf: [
              {
                type: "object",
                properties: {
                  path: { type: "string", minLength: 1, maxLength: 512 },
                  state: { const: "present" },
                  contentHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
                },
                required: ["path", "state", "contentHash"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  path: { type: "string", minLength: 1, maxLength: 512 },
                  state: { const: "absent" },
                },
                required: ["path", "state"],
                additionalProperties: false,
              },
            ],
          },
          minItems: 1,
          maxItems: 64,
        },
        changed: {
          type: "object",
          properties: {
            created: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              maxItems: 64,
              uniqueItems: true,
            },
            updated: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              maxItems: 64,
              uniqueItems: true,
            },
            deleted: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              maxItems: 64,
              uniqueItems: true,
            },
          },
          required: ["created", "updated", "deleted"],
          additionalProperties: false,
        },
        sourceContext: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string", minLength: 1, maxLength: 512 },
              contentHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
              text: { type: "string" },
              coverage: {
                anyOf: [
                  {
                    type: "object",
                    properties: { kind: { const: "file" } },
                    required: ["kind"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    properties: {
                      kind: { const: "lines" },
                      startLine: { type: "integer", minimum: 1, maximum: 9007199254740991 },
                      endLine: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                      endOfFile: { type: "boolean" },
                    },
                    required: ["kind", "startLine", "endLine", "endOfFile"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    properties: {
                      kind: { const: "target" },
                      startByte: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                      endByte: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                    },
                    required: ["kind", "startByte", "endByte"],
                    additionalProperties: false,
                  },
                ],
              },
            },
            required: ["path", "contentHash", "text", "coverage"],
            additionalProperties: false,
          },
          maxItems: 64,
        },
        rewrittenPaths: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 512 },
          maxItems: 64,
          uniqueItems: true,
        },
      },
      required: [
        "protocolRevision",
        "diagnostics",
        "outcome",
        "acceptedHead",
        "sourceChanged",
        "files",
        "changed",
      ],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        protocolRevision: { const: 2 },
        outcome: { enum: ["refused", "stale"] },
        sourceChanged: { const: false },
        acceptedHead: {
          type: "object",
          properties: {
            sessionId: { type: "string", minLength: 1, maxLength: 256 },
            walEpoch: { type: "string", minLength: 1, maxLength: 256 },
            seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            normalizedProjectId: {
              type: "string",
              pattern: "^npr2_b3:[0-9a-f]{32}$",
              minLength: 1,
            },
          },
          required: ["sessionId", "walEpoch", "seq", "normalizedProjectId"],
          additionalProperties: false,
        },
        sourceContext: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string", minLength: 1, maxLength: 512 },
              contentHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
              text: { type: "string" },
              coverage: {
                anyOf: [
                  {
                    type: "object",
                    properties: { kind: { const: "file" } },
                    required: ["kind"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    properties: {
                      kind: { const: "lines" },
                      startLine: { type: "integer", minimum: 1, maximum: 9007199254740991 },
                      endLine: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                      endOfFile: { type: "boolean" },
                    },
                    required: ["kind", "startLine", "endLine", "endOfFile"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    properties: {
                      kind: { const: "target" },
                      startByte: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                      endByte: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                    },
                    required: ["kind", "startByte", "endByte"],
                    additionalProperties: false,
                  },
                ],
              },
            },
            required: ["path", "contentHash", "text", "coverage"],
            additionalProperties: false,
          },
          maxItems: 64,
        },
        diagnostics: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              minItems: 1,
              maxItems: 40,
            },
            omittedCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["items", "omittedCount"],
          additionalProperties: false,
        },
      },
      required: ["protocolRevision", "outcome", "sourceChanged", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        protocolRevision: { const: 2 },
        diagnostics: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              maxItems: 40,
            },
            omittedCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["items", "omittedCount"],
          additionalProperties: false,
        },
        outcome: { const: "confirmation-required" },
        acceptedHead: {
          type: "object",
          properties: {
            sessionId: { type: "string", minLength: 1, maxLength: 256 },
            walEpoch: { type: "string", minLength: 1, maxLength: 256 },
            seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            normalizedProjectId: {
              type: "string",
              pattern: "^npr2_b3:[0-9a-f]{32}$",
              minLength: 1,
            },
          },
          required: ["sessionId", "walEpoch", "seq", "normalizedProjectId"],
          additionalProperties: false,
        },
        confirmation: {
          type: "object",
          properties: {
            state: { const: "held" },
            reasons: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 512 },
              minItems: 1,
              maxItems: 40,
              uniqueItems: true,
            },
          },
          required: ["state", "reasons"],
          additionalProperties: false,
        },
      },
      required: ["protocolRevision", "diagnostics", "outcome", "acceptedHead", "confirmation"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        protocolRevision: { const: 2 },
        outcome: { const: "reconciling" },
        diagnostics: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: { $ref: "#/$defs/AuthoringDiagnosticV2_5" },
              minItems: 1,
              maxItems: 40,
            },
            omittedCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["items", "omittedCount"],
          additionalProperties: false,
        },
      },
      required: ["protocolRevision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
  ],
  $defs: {
    AuthoringDiagnosticV2_5: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        fault: { $ref: "#/$defs/Object_6" },
        message: { type: "string", maxLength: 512 },
        node: { type: "string", maxLength: 512 },
        file: { type: "string", maxLength: 512 },
        line: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        col: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        expected: { type: "string", maxLength: 512 },
        actual: { type: "string", maxLength: 512 },
        tsCode: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        params: { $ref: "#/$defs/Object_9" },
        repair: { $ref: "#/$defs/Object_14" },
      },
      required: ["code", "fault", "message"],
      additionalProperties: false,
    },
    Object_6: { enum: ["user", "system"] },
    Object_9: { $ref: "#/$defs/Readonly_10" },
    Readonly_10: {
      type: "object",
      properties: {},
      additionalProperties: {
        anyOf: [
          { type: "null" },
          { type: "string" },
          { type: "number" },
          { const: false },
          { const: true },
          { type: "array", items: { $ref: "#/$defs/AuthoringJsonV2_11" } },
          { $ref: "#/$defs/Object_13" },
        ],
      },
    },
    AuthoringJsonV2_11: {
      anyOf: [
        { type: "null" },
        { type: "string" },
        { type: "integer", minimum: 0, maximum: 9007199254740991 },
        { const: false },
        { const: true },
        { $ref: "#/$defs/ReadonlyArray_12" },
        { $ref: "#/$defs/Object_13" },
      ],
    },
    ReadonlyArray_12: { type: "array", items: { $ref: "#/$defs/AuthoringJsonV2_11" } },
    Object_13: {
      type: "object",
      properties: {},
      additionalProperties: {
        anyOf: [
          { type: "null" },
          { type: "string" },
          { type: "number" },
          { const: false },
          { const: true },
          { type: "array", items: { $ref: "#/$defs/AuthoringJsonV2_11" } },
          { $ref: "#/$defs/Object_13" },
        ],
      },
    },
    Object_14: { $ref: "#/$defs/Object_15" },
    Object_15: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { $ref: "#/$defs/Readonly_10" } },
      required: ["id", "params"],
      additionalProperties: false,
    },
    RevisionAnnotationV1_49: {
      type: "object",
      properties: {
        sequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        acceptedAt: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        origin: {
          enum: [
            "opening",
            "agent",
            "studio",
            "folder",
            "restore",
            "undo",
            "redo",
            "dependency",
            "library",
            "karst",
          ],
        },
        revision: { const: 1 },
        accepted: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_50" },
        version: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        restoreProvenance: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_52" }, { $ref: "#/$defs/Object_53" }],
        },
        title: { type: "string", minLength: 1, maxLength: 1024 },
        description: { anyOf: [{ type: "null" }, { type: "string" }] },
        milestoneId: { anyOf: [{ type: "null" }, { type: "string", minLength: 1 }] },
        titleSource: { $ref: "#/$defs/Object_55" },
        titleFormatVersion: { anyOf: [{ type: "null" }, { const: 1 }] },
      },
      required: [
        "sequence",
        "acceptedAt",
        "origin",
        "revision",
        "accepted",
        "version",
        "restoreProvenance",
        "title",
        "description",
        "milestoneId",
        "titleSource",
        "titleFormatVersion",
      ],
      additionalProperties: false,
    },
    AcceptedProjectRevisionSelectorV2_50: {
      type: "object",
      properties: {
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
      },
      required: ["acceptedRevisionId", "acceptedRecordId"],
      additionalProperties: false,
    },
    Object_52: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1, maxLength: 256 },
        kind: { const: "revision" },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_50" },
        targetTitle: { type: "string", minLength: 1, maxLength: 1024 },
      },
      required: ["targetSequence", "kind", "target"],
      additionalProperties: false,
    },
    Object_53: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1, maxLength: 256 },
        kind: { const: "milestone" },
        milestoneId: { type: "string", minLength: 1 },
        milestoneTitle: { type: "string", minLength: 1, maxLength: 256 },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_50" },
      },
      required: ["targetSequence", "kind", "milestoneId", "milestoneTitle", "target"],
      additionalProperties: false,
    },
    Object_55: { enum: ["supplied", "generated"] },
  },
} as const;
