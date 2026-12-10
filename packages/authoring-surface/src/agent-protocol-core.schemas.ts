/** Public domain schemas owned beside the corresponding result codecs. */
export const EXPLAIN_DIAGNOSTIC_RESULT_SCHEMA_V1 = {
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
        value: { $ref: "#/$defs/AgentDiagnosticExplanationV1_14" },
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
    AgentDiagnosticExplanationV1_14: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        meaning: { type: "string" },
        fault: { $ref: "#/$defs/Object_5" },
        repairId: { anyOf: [{ type: "null" }, { type: "string" }] },
        topic: { anyOf: [{ type: "null" }, { type: "string" }] },
        fix: { type: "string", minLength: 1 },
        retry: { const: true },
        notice: { const: true },
        requires: { anyOf: [{ type: "null" }, { type: "string" }] },
        agentAction: { $ref: "#/$defs/DiagnosticAgentActionV1_18" },
      },
      required: ["code", "meaning", "fault", "repairId", "agentAction"],
      additionalProperties: false,
    },
    DiagnosticAgentActionV1_18: { enum: ["continue-authoring", "stop-for-review"] },
  },
} as const;

export const GUIDANCE_RESULT_SCHEMA_V1 = {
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
          type: "object",
          properties: {
            text: { type: "string" },
            version: { type: "string" },
            posture: {
              type: "object",
              properties: {
                authEnabled: { type: "boolean" },
                blobStorageEnabled: { type: "boolean" },
                authSignup: { enum: ["open", "invite"] },
              },
              required: ["authEnabled", "blobStorageEnabled", "authSignup"],
              additionalProperties: false,
            },
          },
          required: ["text", "version"],
          additionalProperties: false,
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
  },
} as const;

export const REPRINT_RESULT_SCHEMA_V1 = {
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
                kind: { const: "unchanged" },
                snapshot: {
                  type: "object",
                  properties: {
                    revision: { const: 3 },
                    accepted: {
                      type: "object",
                      properties: {
                        acceptedRevisionId: {
                          type: "string",
                          pattern: "^apr2_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        acceptedRecordId: {
                          type: "string",
                          pattern: "^aprr3_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                      },
                      required: ["acceptedRevisionId", "acceptedRecordId"],
                      additionalProperties: false,
                    },
                    head: {
                      type: "object",
                      properties: {
                        sessionId: { type: "string", minLength: 1 },
                        walEpoch: { type: "string", minLength: 1 },
                        seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                        projectId: {
                          type: "string",
                          pattern: "^npr2_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                      },
                      required: ["sessionId", "walEpoch", "seq", "projectId"],
                      additionalProperties: false,
                    },
                    derivationContextId: { type: "string", pattern: "^dc1_b3:[0-9a-f]{32}$" },
                  },
                  required: ["revision", "accepted", "head", "derivationContextId"],
                  additionalProperties: false,
                },
                reprinted: {
                  type: "array",
                  items: [],
                  minItems: 0,
                  maxItems: 0,
                  additionalItems: false,
                },
              },
              required: ["kind", "snapshot", "reprinted"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { const: "confirmation-required" },
                snapshot: {
                  type: "object",
                  properties: {
                    revision: { const: 3 },
                    accepted: {
                      type: "object",
                      properties: {
                        acceptedRevisionId: {
                          type: "string",
                          pattern: "^apr2_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        acceptedRecordId: {
                          type: "string",
                          pattern: "^aprr3_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                      },
                      required: ["acceptedRevisionId", "acceptedRecordId"],
                      additionalProperties: false,
                    },
                    head: {
                      type: "object",
                      properties: {
                        sessionId: { type: "string", minLength: 1 },
                        walEpoch: { type: "string", minLength: 1 },
                        seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                        projectId: {
                          type: "string",
                          pattern: "^npr2_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                      },
                      required: ["sessionId", "walEpoch", "seq", "projectId"],
                      additionalProperties: false,
                    },
                    derivationContextId: { type: "string", pattern: "^dc1_b3:[0-9a-f]{32}$" },
                  },
                  required: ["revision", "accepted", "head", "derivationContextId"],
                  additionalProperties: false,
                },
                reasons: { type: "array", items: { type: "string" }, minItems: 1 },
                diagnostics: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" } },
              },
              required: ["kind", "snapshot", "reasons", "diagnostics"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                kind: { enum: ["refused", "stale", "reconciling", "held"] },
                diagnostics: {
                  type: "array",
                  items: { $ref: "#/$defs/GateDiagnostic_4" },
                  minItems: 1,
                },
              },
              required: ["kind", "diagnostics"],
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
        kind: { const: "accepted" },
        snapshot: { $ref: "#/$defs/ProjectSnapshotV3_15" },
        reprinted: { $ref: "#/$defs/Object_18" },
        diagnostics: { $ref: "#/$defs/ReadonlyArray_19" },
        revisionAnnotation: { $ref: "#/$defs/Object_20" },
        sourceSynchronization: {
          anyOf: [
            { $ref: "#/$defs/Object_29" },
            { $ref: "#/$defs/Object_31" },
            { $ref: "#/$defs/HeldPhase_32" },
          ],
        },
        application: {
          anyOf: [
            { $ref: "#/$defs/HeldPhase_32" },
            { $ref: "#/$defs/Object_34" },
            { $ref: "#/$defs/Object_35" },
            { $ref: "#/$defs/UnavailablePhase_37" },
          ],
        },
        servedPromotion: {
          anyOf: [
            { $ref: "#/$defs/HeldPhase_32" },
            { $ref: "#/$defs/UnavailablePhase_37" },
            { $ref: "#/$defs/Object_39" },
            { $ref: "#/$defs/Object_41" },
          ],
        },
      },
      required: [
        "kind",
        "snapshot",
        "reprinted",
        "diagnostics",
        "sourceSynchronization",
        "application",
        "servedPromotion",
      ],
      additionalProperties: false,
    },
    ProjectSnapshotV3_15: {
      type: "object",
      properties: {
        revision: { const: 3 },
        accepted: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_16" },
        head: { $ref: "#/$defs/FinalProjectHeadRefV2_17" },
        derivationContextId: { type: "string", pattern: "^dc1_b3:[0-9a-f]{32}$" },
      },
      required: ["revision", "accepted", "head", "derivationContextId"],
      additionalProperties: false,
    },
    AcceptedProjectRevisionSelectorV2_16: {
      type: "object",
      properties: {
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
      },
      required: ["acceptedRevisionId", "acceptedRecordId"],
      additionalProperties: false,
    },
    FinalProjectHeadRefV2_17: {
      type: "object",
      properties: {
        sessionId: { type: "string", minLength: 1 },
        walEpoch: { type: "string", minLength: 1 },
        seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        projectId: { type: "string", pattern: "^npr2_b3:[0-9a-f]{32}$", minLength: 1 },
      },
      required: ["sessionId", "walEpoch", "seq", "projectId"],
      additionalProperties: false,
    },
    Object_18: { type: "array", items: { type: "string" } },
    ReadonlyArray_19: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" } },
    Object_20: { $ref: "#/$defs/RevisionAnnotationV1_21" },
    RevisionAnnotationV1_21: {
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
        accepted: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_16" },
        version: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        restoreProvenance: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_23" }, { $ref: "#/$defs/Object_24" }],
        },
        title: { type: "string", minLength: 1, maxLength: 1024 },
        description: { anyOf: [{ type: "null" }, { type: "string" }] },
        milestoneId: { anyOf: [{ type: "null" }, { type: "string", minLength: 1 }] },
        titleSource: { $ref: "#/$defs/Object_26" },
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
    Object_23: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1 },
        kind: { const: "revision" },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_16" },
        targetTitle: { type: "string", minLength: 1 },
      },
      required: ["targetSequence", "kind", "target"],
      additionalProperties: false,
    },
    Object_24: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1 },
        kind: { const: "milestone" },
        milestoneId: { type: "string", minLength: 1 },
        milestoneTitle: { type: "string", minLength: 1 },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_16" },
      },
      required: ["targetSequence", "kind", "milestoneId", "milestoneTitle", "target"],
      additionalProperties: false,
    },
    Object_26: { enum: ["supplied", "generated"] },
    Object_29: {
      type: "object",
      properties: {
        kind: { $ref: "#/$defs/Object_30" },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_17" },
      },
      required: ["kind", "acceptedHead"],
      additionalProperties: false,
    },
    Object_30: { enum: ["pending", "synchronized", "superseded"] },
    Object_31: {
      type: "object",
      properties: { kind: { const: "not-applicable" } },
      required: ["kind"],
      additionalProperties: false,
    },
    HeldPhase_32: {
      type: "object",
      properties: {
        kind: { const: "held" },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_17" },
        diagnostics: { $ref: "#/$defs/Object_3" },
      },
      required: ["kind", "acceptedHead", "diagnostics"],
      additionalProperties: false,
    },
    Object_3: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" }, minItems: 1 },
    Object_34: {
      type: "object",
      properties: {
        kind: { const: "active" },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_17" },
      },
      required: ["kind", "acceptedHead"],
      additionalProperties: false,
    },
    Object_35: {
      type: "object",
      properties: { kind: { $ref: "#/$defs/Object_36" } },
      required: ["kind"],
      additionalProperties: false,
    },
    Object_36: { enum: ["inactive", "none"] },
    UnavailablePhase_37: {
      type: "object",
      properties: { kind: { const: "unavailable" }, diagnostics: { $ref: "#/$defs/Object_3" } },
      required: ["kind", "diagnostics"],
      additionalProperties: false,
    },
    Object_39: {
      type: "object",
      properties: {
        kind: { $ref: "#/$defs/Object_40" },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_17" },
      },
      required: ["kind", "acceptedHead"],
      additionalProperties: false,
    },
    Object_40: { enum: ["pending", "served"] },
    Object_41: {
      type: "object",
      properties: { kind: { const: "none" } },
      required: ["kind"],
      additionalProperties: false,
    },
  },
} as const;

export const CLEANUP_RESULT_SCHEMA_V1 = {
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
        outcome: {
          enum: [
            "refused",
            "stale",
            "confirmation-required",
            "unknown",
            "completed",
            "waiting",
            "not-eligible",
            "declined",
          ],
        },
        operationId: { anyOf: [{ type: "null" }, { type: "string", minLength: 1 }] },
        preview: { anyOf: [{ type: "null" }, { $ref: "#/$defs/DatabaseCleanupPreviewV1_16" }] },
        diagnostics: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" } },
        reply: { type: "string" },
        notices: { type: "array", items: { $ref: "#/$defs/GateDiagnostic_4" }, minItems: 1 },
        matched: { const: 0 },
      },
      required: ["revision", "outcome", "operationId", "preview", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { revision: { const: 1 }, outcome: { const: "served" }, value: false },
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
    DatabaseCleanupPreviewV1_16: {
      type: "object",
      properties: {
        projectRoot: { type: "string", minLength: 1 },
        database: { $ref: "#/$defs/Object_17" },
        acceptedRevisionId: { type: "string", minLength: 1 },
        acceptedRecordId: { type: "string", minLength: 1 },
        activeVersionId: { type: "string", minLength: 1 },
        activeManifestDigest: { type: "string", minLength: 1 },
        workspaceRevision: { type: "string", minLength: 1 },
        plan: {
          anyOf: [
            { $ref: "#/$defs/DatabaseCleanupPlanV1_19" },
            { $ref: "#/$defs/DatabaseCleanupRowRemovePlanV1" },
            { $ref: "#/$defs/DatabaseCleanupRowUpdatePlanV1" },
          ],
        },
        blockingRevisions: { $ref: "#/$defs/ReadonlyArray_24" },
        dataLossWarning: { type: "string" },
      },
      required: [
        "projectRoot",
        "database",
        "acceptedRevisionId",
        "acceptedRecordId",
        "activeVersionId",
        "activeManifestDigest",
        "workspaceRevision",
        "plan",
        "blockingRevisions",
        "dataLossWarning",
      ],
      additionalProperties: false,
    },
    Object_17: {
      type: "object",
      properties: {
        kind: { $ref: "#/$defs/Object_18" },
        identity: { type: "string", minLength: 1 },
      },
      required: ["kind", "identity"],
      additionalProperties: false,
    },
    Object_18: { enum: ["pglite", "postgres-managed", "sqlite"] },
    DatabaseCleanupPlanV1_19: {
      type: "object",
      properties: {
        revision: { const: 1 },
        cleanupId: { type: "string", minLength: 1 },
        entity: { type: "string", minLength: 1 },
        scope: { enum: ["columns", "entity"] },
        columns: { $ref: "#/$defs/ReadonlyArray_22" },
      },
      required: ["revision", "cleanupId", "entity", "scope", "columns"],
      additionalProperties: false,
    },
    ReadonlyArray_22: { type: "array", items: { $ref: "#/$defs/Object_23" } },
    Object_23: {
      type: "object",
      properties: { field: { type: "string" }, physical: { type: "string", minLength: 1 } },
      required: ["field", "physical"],
      additionalProperties: false,
    },
    ReadonlyArray_24: { type: "array", items: { type: "string" } },
    DatabaseCleanupRowRemovePlanV1: {
      type: "object",
      properties: {
        revision: { const: 1 },
        cleanupId: { type: "string", minLength: 1 },
        entity: { type: "string", minLength: 1 },
        scope: { const: "row-remove" },
        columns: { type: "array", maxItems: 0 },
        collection: { type: "string", minLength: 1 },
        rows: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              id: { type: "string", minLength: 1 },
              cells: { type: "object" },
              cut: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    field: { type: "string", minLength: 1 },
                    bytes: { type: "integer", minimum: 0 },
                  },
                  required: ["field", "bytes"],
                  additionalProperties: false,
                },
              },
            },
            required: ["id", "cells", "cut"],
            additionalProperties: false,
          },
        },
        labels: {
          type: "object",
          properties: {
            fields: { type: "object", additionalProperties: { type: "string" } },
            references: {
              type: "object",
              additionalProperties: { type: "object", additionalProperties: { type: "string" } },
            },
          },
          required: ["fields", "references"],
          additionalProperties: false,
        },
        rowsDigest: { type: "string", minLength: 1 },
      },
      required: [
        "revision",
        "cleanupId",
        "entity",
        "scope",
        "columns",
        "collection",
        "rows",
        "labels",
        "rowsDigest",
      ],
      additionalProperties: false,
    },
    DatabaseCleanupRowUpdatePlanV1: {
      type: "object",
      properties: {
        revision: { const: 1 },
        cleanupId: { type: "string", minLength: 1 },
        entity: { type: "string", minLength: 1 },
        scope: { const: "row-update" },
        columns: { type: "array", maxItems: 0 },
        collection: { type: "string", minLength: 1 },
        after: { type: "object" },
        rows: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              id: { type: "string", minLength: 1 },
              label: { type: "string" },
              before: { type: "object" },
              stamped: { type: "object" },
              cut: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    field: { type: "string", minLength: 1 },
                    bytes: { type: "integer", minimum: 0 },
                  },
                  required: ["field", "bytes"],
                  additionalProperties: false,
                },
              },
            },
            required: ["id", "label", "before", "stamped", "cut"],
            additionalProperties: false,
          },
        },
        labels: {
          type: "object",
          properties: {
            fields: { type: "object", additionalProperties: { type: "string" } },
            references: {
              type: "object",
              additionalProperties: { type: "object", additionalProperties: { type: "string" } },
            },
          },
          required: ["fields", "references"],
          additionalProperties: false,
        },
        rowsDigest: { type: "string", minLength: 1 },
        resultDigest: { type: "string", minLength: 1 },
      },
      required: [
        "revision",
        "cleanupId",
        "entity",
        "scope",
        "columns",
        "collection",
        "after",
        "rows",
        "labels",
        "rowsDigest",
        "resultDigest",
      ],
      additionalProperties: false,
    },
  },
} as const;

/** The data tools' results (`data-tools-contract.ts`). A refusal is one arm shared by every data tool. */
const DATA_GATE_DIAGNOSTIC = {
  type: "object",
  properties: {
    code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
    fault: { enum: ["user", "system"] },
    message: { type: "string" },
    node: { type: "string" },
    file: { type: "string" },
    line: { type: "integer", minimum: 0 },
    col: { type: "integer", minimum: 0 },
    expected: { type: "string" },
    actual: { type: "string" },
    tsCode: { type: "integer", minimum: 0 },
    params: { type: "object" },
    repair: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { type: "object" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  required: ["code", "fault", "message"],
  additionalProperties: false,
} as const;
const DATA_DIAGNOSTICS = {
  type: "array",
  items: { $ref: "#/$defs/GateDiagnostic" },
  minItems: 1,
} as const;
const DATA_REFUSED_ARM = {
  type: "object",
  properties: {
    revision: { const: 1 },
    outcome: { const: "refused" },
    diagnostics: DATA_DIAGNOSTICS,
  },
  required: ["revision", "outcome", "diagnostics"],
  additionalProperties: false,
} as const;
const DATA_COUNT = { type: "integer", minimum: 0 } as const;
const DATA_ROWS = { type: "array", items: { type: "object" } } as const;

function dataResultSchema<const Arms extends readonly object[]>(...arms: Arms) {
  return {
    type: "object",
    anyOf: [DATA_REFUSED_ARM, ...arms],
    $defs: { GateDiagnostic: DATA_GATE_DIAGNOSTIC },
  } as const;
}
function fetchedArm<const P extends Record<string, object>>(properties: P) {
  return {
    type: "object",
    properties: {
      revision: { const: 1 },
      outcome: { const: "fetched" },
      collection: { type: "string", minLength: 1 },
      ...properties,
    },
    required: ["revision", "outcome", "collection", ...Object.keys(properties)],
    additionalProperties: false,
  } as const;
}

export const DATA_FIND_RESULT_SCHEMA_V1 = dataResultSchema(
  fetchedArm({
    rowCount: DATA_COUNT,
    rows: DATA_ROWS,
    nextOffset: { anyOf: [{ type: "null" }, DATA_COUNT] },
    omittedFields: { type: "array", items: { type: "string" } },
    cutCells: {
      type: "array",
      items: {
        type: "object",
        properties: { path: { type: "string" }, field: { type: "string" }, bytes: DATA_COUNT },
        required: ["path", "field", "bytes"],
        additionalProperties: false,
      },
    },
  }),
);
export const DATA_COUNT_RESULT_SCHEMA_V1 = dataResultSchema(fetchedArm({ count: DATA_COUNT }));
export const DATA_DISTINCT_RESULT_SCHEMA_V1 = dataResultSchema(
  fetchedArm({ values: { type: "array" } }),
);
export const DATA_AGGREGATE_RESULT_SCHEMA_V1 = dataResultSchema(fetchedArm({ rows: DATA_ROWS }));
export const DATA_SCHEMA_RESULT_SCHEMA_V1 = dataResultSchema(
  {
    type: "object",
    properties: {
      revision: { const: 1 },
      outcome: { const: "described" },
      collections: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1 },
            title: { type: "string" },
            fieldCount: DATA_COUNT,
          },
          required: ["name", "fieldCount"],
          additionalProperties: false,
        },
      },
    },
    required: ["revision", "outcome", "collections"],
    additionalProperties: false,
  },
  {
    type: "object",
    properties: {
      revision: { const: 1 },
      outcome: { const: "described" },
      collection: { type: "string", minLength: 1 },
      fields: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string", minLength: 1 },
            type: {
              enum: [
                "id",
                "text",
                "number",
                "boolean",
                "date",
                "blob",
                "json",
                "enum",
                "relationship",
              ],
            },
            required: { type: "boolean" },
            unique: { type: "boolean" },
            default: {},
            enumValues: { type: "array", items: { type: "string" } },
            multiple: { const: true },
            target: { type: "string", minLength: 1 },
            relation: { type: "string", minLength: 1 },
            stampWhen: {
              anyOf: [
                { enum: ["create"] },
                {
                  type: "object",
                  minProperties: 1,
                  maxProperties: 1,
                  additionalProperties: { type: ["string", "boolean"] },
                },
              ],
            },
          },
          required: ["key", "type", "required", "unique"],
          additionalProperties: false,
        },
      },
    },
    required: ["revision", "outcome", "collection", "fields"],
    additionalProperties: false,
  },
);
export const DATA_CREATE_RESULT_SCHEMA_V1 = dataResultSchema(
  // A data_create's refusal also carries its reading of the rows.
  {
    ...DATA_REFUSED_ARM,
    properties: { ...DATA_REFUSED_ARM.properties, notices: DATA_DIAGNOSTICS },
  },
  {
    type: "object",
    properties: {
      revision: { const: 1 },
      outcome: { const: "created" },
      collection: { type: "string", minLength: 1 },
      ids: { type: "array", items: { type: "string", minLength: 1 } },
      notices: DATA_DIAGNOSTICS,
    },
    required: ["revision", "outcome", "collection", "ids"],
    additionalProperties: false,
  },
  {
    type: "object",
    properties: {
      revision: { const: 1 },
      outcome: { const: "uncertain" },
      collection: { type: "string", minLength: 1 },
      diagnostics: DATA_DIAGNOSTICS,
      notices: DATA_DIAGNOSTICS,
    },
    required: ["revision", "outcome", "collection", "diagnostics"],
    additionalProperties: false,
  },
);
