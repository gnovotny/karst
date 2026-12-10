/** Public domain schemas owned beside the corresponding result codecs. */
export const READ_HISTORY_RESULT_SCHEMA_V1 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        revision: {
          const: 2,
        },
        outcome: {
          const: "refused",
        },
        diagnostics: {
          type: "array",
          items: {
            type: "object",
            properties: {
              code: {
                type: "string",
                minLength: 1,
                pattern: "^KST_[A-Z0-9_]+$",
              },
              fault: {
                enum: ["user", "system"],
              },
              message: {
                type: "string",
              },
              repair: {
                type: "object",
                properties: {
                  id: {
                    type: "string",
                    minLength: 1,
                  },
                  params: {
                    type: "object",
                    properties: {},
                    additionalProperties: true,
                  },
                },
                required: ["id", "params"],
                additionalProperties: false,
              },
            },
            required: ["code", "fault", "message", "repair"],
            additionalProperties: false,
          },
        },
      },
      required: ["revision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        revision: {
          const: 2,
        },
        outcome: {
          const: "served",
        },
        value: {
          anyOf: [
            {
              type: "object",
              properties: {
                observationVersion: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
                order: {
                  const: "newest-first",
                },
                entries: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      sequence: {
                        type: "integer",
                        minimum: 0,
                        maximum: 9007199254740991,
                      },
                      annotation: {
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
                          revision: {
                            const: 1,
                          },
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
                          version: {
                            type: "integer",
                            minimum: 0,
                            maximum: 9007199254740991,
                          },
                          restoreProvenance: {
                            anyOf: [
                              {
                                type: "null",
                              },
                              {
                                type: "object",
                                properties: {
                                  targetSequence: {
                                    type: "integer",
                                    minimum: 0,
                                    maximum: 9007199254740991,
                                  },
                                  operationId: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                  kind: {
                                    const: "revision",
                                  },
                                  target: {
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
                                  targetTitle: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                },
                                required: ["targetSequence", "kind", "target"],
                                additionalProperties: false,
                              },
                              {
                                type: "object",
                                properties: {
                                  targetSequence: {
                                    type: "integer",
                                    minimum: 0,
                                    maximum: 9007199254740991,
                                  },
                                  operationId: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                  kind: {
                                    const: "milestone",
                                  },
                                  milestoneId: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                  milestoneTitle: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                  target: {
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
                                },
                                required: [
                                  "targetSequence",
                                  "kind",
                                  "milestoneId",
                                  "milestoneTitle",
                                  "target",
                                ],
                                additionalProperties: false,
                              },
                            ],
                          },
                          title: {
                            type: "string",
                            minLength: 1,
                            maxLength: 1024,
                          },
                          description: {
                            anyOf: [
                              {
                                type: "null",
                              },
                              {
                                type: "string",
                              },
                            ],
                          },
                          milestoneId: {
                            anyOf: [
                              {
                                type: "null",
                              },
                              {
                                type: "string",
                                minLength: 1,
                              },
                            ],
                          },
                          titleSource: {
                            enum: ["supplied", "generated"],
                          },
                          titleFormatVersion: {
                            anyOf: [
                              {
                                type: "null",
                              },
                              {
                                const: 1,
                              },
                            ],
                          },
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
                    },
                    required: ["sequence", "annotation"],
                    additionalProperties: false,
                  },
                },
                nextCursor: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "object",
                      properties: {
                        observationVersion: {
                          type: "integer",
                          minimum: 0,
                          maximum: 9007199254740991,
                        },
                        beforeSequence: {
                          type: "integer",
                          minimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["observationVersion", "beforeSequence"],
                      additionalProperties: false,
                    },
                  ],
                },
              },
              required: ["observationVersion", "order", "entries", "nextCursor"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                observationVersion: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
                entries: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      returnTargetSequence: {
                        anyOf: [
                          { type: "null" },
                          { type: "integer", minimum: 0, maximum: 9007199254740991 },
                        ],
                      },
                      memberCount: {
                        type: "integer",
                        minimum: 0,
                        maximum: 9007199254740991,
                      },
                      revision: {
                        const: 1,
                      },
                      id: {
                        type: "string",
                        minLength: 1,
                      },
                      title: {
                        type: "string",
                        minLength: 1,
                        maxLength: 256,
                      },
                      description: {
                        anyOf: [
                          {
                            type: "null",
                          },
                          {
                            type: "string",
                          },
                        ],
                      },
                      status: {
                        enum: ["open", "completed"],
                      },
                      returnTarget: {
                        anyOf: [
                          {
                            type: "null",
                          },
                          {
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
                        ],
                      },
                      version: {
                        type: "integer",
                        minimum: 0,
                        maximum: 9007199254740991,
                      },
                    },
                    required: [
                      "returnTargetSequence",
                      "memberCount",
                      "revision",
                      "id",
                      "title",
                      "description",
                      "status",
                      "returnTarget",
                      "version",
                    ],
                    additionalProperties: false,
                  },
                },
                nextCursor: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "string",
                    },
                  ],
                },
                defaultMilestoneId: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "string",
                    },
                  ],
                },
              },
              required: ["observationVersion", "entries", "nextCursor", "defaultMilestoneId"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                observationVersion: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
                milestoneId: {
                  type: "string",
                  minLength: 1,
                },
                entries: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      sequence: {
                        type: "integer",
                        minimum: 0,
                        maximum: 9007199254740991,
                      },
                      selector: {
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
                    },
                    required: ["sequence", "selector"],
                    additionalProperties: false,
                  },
                },
                nextCursor: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "object",
                      properties: {
                        observationVersion: {
                          type: "integer",
                          minimum: 0,
                          maximum: 9007199254740991,
                        },
                        afterSequence: {
                          type: "integer",
                          minimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["observationVersion", "afterSequence"],
                      additionalProperties: false,
                    },
                  ],
                },
              },
              required: ["observationVersion", "milestoneId", "entries", "nextCursor"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                returnTargetSequence: {
                  anyOf: [
                    { type: "null" },
                    { type: "integer", minimum: 0, maximum: 9007199254740991 },
                  ],
                },
                memberCount: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
                revision: {
                  const: 1,
                },
                id: {
                  type: "string",
                  minLength: 1,
                },
                title: {
                  type: "string",
                  minLength: 1,
                  maxLength: 256,
                },
                description: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "string",
                    },
                  ],
                },
                status: {
                  enum: ["open", "completed"],
                },
                returnTarget: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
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
                  ],
                },
                version: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
              },
              required: [
                "returnTargetSequence",
                "memberCount",
                "revision",
                "id",
                "title",
                "description",
                "status",
                "returnTarget",
                "version",
              ],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                revision: {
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
                    revision: {
                      const: 1,
                    },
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
                    version: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    restoreProvenance: {
                      anyOf: [
                        {
                          type: "null",
                        },
                        {
                          type: "object",
                          properties: {
                            targetSequence: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                            operationId: {
                              type: "string",
                              minLength: 1,
                            },
                            kind: {
                              const: "revision",
                            },
                            target: {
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
                            targetTitle: {
                              type: "string",
                              minLength: 1,
                            },
                          },
                          required: ["targetSequence", "kind", "target"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            targetSequence: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                            operationId: {
                              type: "string",
                              minLength: 1,
                            },
                            kind: {
                              const: "milestone",
                            },
                            milestoneId: {
                              type: "string",
                              minLength: 1,
                            },
                            milestoneTitle: {
                              type: "string",
                              minLength: 1,
                            },
                            target: {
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
                          },
                          required: [
                            "targetSequence",
                            "kind",
                            "milestoneId",
                            "milestoneTitle",
                            "target",
                          ],
                          additionalProperties: false,
                        },
                      ],
                    },
                    title: {
                      type: "string",
                      minLength: 1,
                      maxLength: 1024,
                    },
                    description: {
                      anyOf: [
                        {
                          type: "null",
                        },
                        {
                          type: "string",
                        },
                      ],
                    },
                    milestoneId: {
                      anyOf: [
                        {
                          type: "null",
                        },
                        {
                          type: "string",
                          minLength: 1,
                        },
                      ],
                    },
                    titleSource: {
                      enum: ["supplied", "generated"],
                    },
                    titleFormatVersion: {
                      anyOf: [
                        {
                          type: "null",
                        },
                        {
                          const: 1,
                        },
                      ],
                    },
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
              },
              required: ["revision"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                basis: {
                  const: "retained-revision",
                },
                selector: {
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
                sequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                path: {
                  type: "string",
                  minLength: 1,
                  maxLength: 4096,
                },
                byteLength: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
                offset: {
                  type: "integer",
                  minimum: 0,
                  maximum: 9007199254740991,
                },
                bytesBase64: {
                  type: "string",
                },
                nextOffset: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                  ],
                },
              },
              required: [
                "basis",
                "selector",
                "sequence",
                "path",
                "byteLength",
                "offset",
                "bytesBase64",
                "nextOffset",
              ],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                shortLength: { type: "integer", minimum: 7, maximum: 32 },
                incarnation: {
                  type: "string",
                  minLength: 1,
                },
                selection: {
                  anyOf: [
                    {
                      type: "object",
                      properties: {
                        mode: {
                          const: "latest",
                        },
                        generation: {
                          type: "integer",
                          minimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["mode", "generation"],
                      additionalProperties: false,
                    },
                    {
                      type: "object",
                      properties: {
                        mode: {
                          const: "historical",
                        },
                        generation: {
                          type: "integer",
                          minimum: 0,
                          maximum: 9007199254740991,
                        },
                        target: {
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
                        origin: {
                          anyOf: [
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  const: "revision",
                                },
                              },
                              required: ["kind"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  const: "milestone",
                                },
                                milestoneId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                milestoneTitle: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["kind", "milestoneId", "milestoneTitle"],
                              additionalProperties: false,
                            },
                          ],
                        },
                      },
                      required: ["mode", "generation", "target", "origin"],
                      additionalProperties: false,
                    },
                  ],
                },
                activation: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "object",
                      properties: {
                        kind: {
                          const: "active",
                        },
                        selection: {
                          anyOf: [
                            {
                              type: "object",
                              properties: {
                                mode: {
                                  const: "latest",
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              required: ["mode", "generation"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                mode: {
                                  const: "historical",
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                target: {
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
                                origin: {
                                  anyOf: [
                                    {
                                      type: "object",
                                      properties: {
                                        kind: {
                                          const: "revision",
                                        },
                                      },
                                      required: ["kind"],
                                      additionalProperties: false,
                                    },
                                    {
                                      type: "object",
                                      properties: {
                                        kind: {
                                          const: "milestone",
                                        },
                                        milestoneId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        milestoneTitle: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: ["kind", "milestoneId", "milestoneTitle"],
                                      additionalProperties: false,
                                    },
                                  ],
                                },
                              },
                              required: ["mode", "generation", "target", "origin"],
                              additionalProperties: false,
                            },
                          ],
                        },
                        record: {
                          type: "object",
                          properties: {
                            format: {
                              const: 2,
                            },
                            promotionCursor: {
                              type: "object",
                              properties: {
                                epoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              required: ["epoch", "seq"],
                              additionalProperties: false,
                            },
                            selection: {
                              anyOf: [
                                {
                                  type: "object",
                                  properties: {
                                    mode: {
                                      const: "latest",
                                    },
                                    generation: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["mode", "generation"],
                                  additionalProperties: false,
                                },
                                {
                                  type: "object",
                                  properties: {
                                    mode: {
                                      const: "historical",
                                    },
                                    generation: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    target: {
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
                                    origin: {
                                      anyOf: [
                                        {
                                          type: "object",
                                          properties: {
                                            kind: {
                                              const: "revision",
                                            },
                                          },
                                          required: ["kind"],
                                          additionalProperties: false,
                                        },
                                        {
                                          type: "object",
                                          properties: {
                                            kind: {
                                              const: "milestone",
                                            },
                                            milestoneId: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            milestoneTitle: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                          },
                                          required: ["kind", "milestoneId", "milestoneTitle"],
                                          additionalProperties: false,
                                        },
                                      ],
                                    },
                                  },
                                  required: ["mode", "generation", "target", "origin"],
                                  additionalProperties: false,
                                },
                              ],
                            },
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  pattern: "^npr2_b3:[0-9a-f]{32}$",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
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
                            checkpointDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                            publicationReceipt: {
                              type: "object",
                              properties: {
                                publicationRef: {
                                  type: "string",
                                  pattern: "^pp1_b3:[0-9a-f]{32}$",
                                  minLength: 1,
                                },
                                acceptedRevisionId: {
                                  type: "string",
                                  pattern: "^apr2_b3:[0-9a-f]{32}$",
                                  minLength: 1,
                                },
                                acceptedHead: {
                                  type: "object",
                                  properties: {
                                    sessionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    walEpoch: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    seq: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    projectId: {
                                      type: "string",
                                      pattern: "^npr2_b3:[0-9a-f]{32}$",
                                      minLength: 1,
                                    },
                                  },
                                  required: ["sessionId", "walEpoch", "seq", "projectId"],
                                  additionalProperties: false,
                                },
                                checkpointDigest: {
                                  type: "string",
                                  pattern: "^b3:[0-9a-f]{32}$",
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                carrier: {
                                  type: "object",
                                  properties: {
                                    path: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 4096,
                                    },
                                    moduleId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                  },
                                  required: ["path", "moduleId"],
                                  additionalProperties: false,
                                },
                                clientImageId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
                                coldModule: {
                                  anyOf: [
                                    { type: "null" },
                                    {
                                      type: "object",
                                      properties: {
                                        url: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        hash: {
                                          type: "string",
                                          pattern: "^b3:[0-9a-f]{32}$",
                                        },
                                      },
                                      required: ["url", "hash"],
                                      additionalProperties: false,
                                    },
                                  ],
                                },
                                styleAuthorityDigest: {
                                  type: "string",
                                  pattern: "^b3:[0-9a-f]{32}$",
                                },
                                stylesheetGraph: {
                                  type: "object",
                                  properties: {
                                    selectedEntries: {
                                      type: "array",
                                      items: {
                                        type: "string",
                                      },
                                    },
                                    graphId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    compileInputId: {
                                      type: "string",
                                      pattern: "^sci2_b3:[0-9a-f]{32}$",
                                    },
                                    artifactId: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                    cssDigest: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                  },
                                  required: [
                                    "selectedEntries",
                                    "graphId",
                                    "compileInputId",
                                    "artifactId",
                                    "cssDigest",
                                  ],
                                  additionalProperties: false,
                                },
                                compilerInputs: {
                                  type: "object",
                                  properties: {
                                    installedGraphIdentity: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                    sortedRequestedSpecifiers: {
                                      type: "array",
                                      items: {
                                        type: "string",
                                      },
                                    },
                                    baseClientLibraryHash: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                    ecosystemCandidateDigest: {
                                      anyOf: [
                                        {
                                          type: "null",
                                        },
                                        {
                                          type: "string",
                                          pattern: "^b3:[0-9a-f]{32}$",
                                        },
                                      ],
                                    },
                                    ecosystemModuleHash: {
                                      anyOf: [
                                        {
                                          type: "null",
                                        },
                                        {
                                          type: "string",
                                          pattern: "^b3:[0-9a-f]{32}$",
                                        },
                                      ],
                                    },
                                    ecosystemModuleUrl: {
                                      anyOf: [
                                        {
                                          type: "null",
                                        },
                                        {
                                          type: "string",
                                        },
                                      ],
                                    },
                                    browserShellDigest: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                  },
                                  required: [
                                    "installedGraphIdentity",
                                    "sortedRequestedSpecifiers",
                                    "baseClientLibraryHash",
                                    "ecosystemCandidateDigest",
                                    "ecosystemModuleHash",
                                    "ecosystemModuleUrl",
                                    "browserShellDigest",
                                  ],
                                  additionalProperties: false,
                                },
                                artifactDigests: {
                                  type: "array",
                                  items: {
                                    type: "object",
                                    properties: {
                                      storageKey: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      digest: {
                                        type: "string",
                                        pattern: "^b3:[0-9a-f]{32}$",
                                      },
                                    },
                                    required: ["storageKey", "digest"],
                                    additionalProperties: false,
                                  },
                                },
                                builderInputDigest: {
                                  type: "string",
                                  pattern: "^b3:[0-9a-f]{32}$",
                                },
                                versionId: {
                                  type: "string",
                                  pattern: "^b3:[0-9a-f]{32}$",
                                },
                                sourceOnly: {
                                  type: "object",
                                  properties: {
                                    server: {
                                      type: "boolean",
                                    },
                                    database: {
                                      const: false,
                                    },
                                    schema: {
                                      type: "boolean",
                                    },
                                    zero: {
                                      const: false,
                                    },
                                    docker: {
                                      const: false,
                                    },
                                  },
                                  required: ["server", "database", "schema", "zero", "docker"],
                                  additionalProperties: false,
                                },
                              },
                              required: [
                                "publicationRef",
                                "acceptedHead",
                                "checkpointDigest",
                                "projectId",
                                "carrier",
                                "clientImageId",
                                "coldModule",
                                "styleAuthorityDigest",
                                "stylesheetGraph",
                                "compilerInputs",
                                "artifactDigests",
                                "builderInputDigest",
                                "versionId",
                                "sourceOnly",
                              ],
                              additionalProperties: false,
                            },
                            lifecycle: {
                              type: "object",
                              properties: {
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                manifestDigest: {
                                  type: "string",
                                  minLength: 1,
                                },
                                readinessDigest: {
                                  type: "string",
                                  pattern: "^b3:[0-9a-f]{32}$",
                                },
                                manifest: {
                                  type: "object",
                                  properties: {
                                    adapter: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    projectRoot: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    lease: {
                                      type: "object",
                                      properties: {
                                        root: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        socketPath: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        dev: {
                                          type: "integer",
                                          minimum: 0,
                                          maximum: 9007199254740991,
                                        },
                                        ino: {
                                          type: "integer",
                                          minimum: 0,
                                          maximum: 9007199254740991,
                                        },
                                        ownershipToken: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: [
                                        "root",
                                        "socketPath",
                                        "dev",
                                        "ino",
                                        "ownershipToken",
                                      ],
                                      additionalProperties: false,
                                    },
                                    generation: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    publicationRef: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    acceptedVersionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    acceptedHead: {
                                      type: "object",
                                      properties: {
                                        sessionId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        walEpoch: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        seq: {
                                          type: "integer",
                                          minimum: 0,
                                          maximum: 9007199254740991,
                                        },
                                        projectId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: ["sessionId", "walEpoch", "seq", "projectId"],
                                      additionalProperties: false,
                                    },
                                    acceptedRevisionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    acceptedRecordId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    manifestDigest: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    ownedResourceIds: {
                                      type: "array",
                                      items: {
                                        type: "string",
                                      },
                                    },
                                  },
                                  required: [
                                    "adapter",
                                    "projectRoot",
                                    "lease",
                                    "generation",
                                    "publicationRef",
                                    "acceptedVersionId",
                                    "manifestDigest",
                                    "ownedResourceIds",
                                  ],
                                  additionalProperties: false,
                                },
                                readiness: {
                                  type: "object",
                                  properties: {
                                    adapter: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    projectRoot: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    lease: {
                                      type: "object",
                                      properties: {
                                        root: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        socketPath: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        dev: {
                                          type: "integer",
                                          minimum: 0,
                                          maximum: 9007199254740991,
                                        },
                                        ino: {
                                          type: "integer",
                                          minimum: 0,
                                          maximum: 9007199254740991,
                                        },
                                        ownershipToken: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: [
                                        "root",
                                        "socketPath",
                                        "dev",
                                        "ino",
                                        "ownershipToken",
                                      ],
                                      additionalProperties: false,
                                    },
                                    generation: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    publicationRef: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    acceptedVersionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    acceptedHead: {
                                      type: "object",
                                      properties: {
                                        sessionId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        walEpoch: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        seq: {
                                          type: "integer",
                                          minimum: 0,
                                          maximum: 9007199254740991,
                                        },
                                        projectId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: ["sessionId", "walEpoch", "seq", "projectId"],
                                      additionalProperties: false,
                                    },
                                    acceptedRevisionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    acceptedRecordId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    manifestDigest: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    evidence: true,
                                  },
                                  required: [
                                    "adapter",
                                    "projectRoot",
                                    "lease",
                                    "generation",
                                    "publicationRef",
                                    "acceptedVersionId",
                                    "manifestDigest",
                                    "evidence",
                                  ],
                                  additionalProperties: false,
                                },
                              },
                              required: [
                                "generation",
                                "manifestDigest",
                                "readinessDigest",
                                "manifest",
                                "readiness",
                              ],
                              additionalProperties: false,
                            },
                            browserRelease: {
                              type: "object",
                              properties: {
                                publicationRef: {
                                  type: "string",
                                  pattern: "^pp1_b3:[0-9a-f]{32}$",
                                  minLength: 1,
                                },
                                versionId: {
                                  type: "string",
                                  pattern: "^b3:[0-9a-f]{32}$",
                                },
                                acceptedHead: {
                                  type: "object",
                                  properties: {
                                    sessionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    walEpoch: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    seq: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    projectId: {
                                      type: "string",
                                      pattern: "^npr2_b3:[0-9a-f]{32}$",
                                      minLength: 1,
                                    },
                                  },
                                  required: ["sessionId", "walEpoch", "seq", "projectId"],
                                  additionalProperties: false,
                                },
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
                                clientImageId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
                                coldModule: {
                                  anyOf: [
                                    { type: "null" },
                                    {
                                      type: "object",
                                      properties: {
                                        url: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        hash: {
                                          type: "string",
                                          pattern: "^b3:[0-9a-f]{32}$",
                                        },
                                      },
                                      required: ["url", "hash"],
                                      additionalProperties: false,
                                    },
                                  ],
                                },
                                stylesheetGraph: {
                                  type: "object",
                                  properties: {
                                    selectedEntries: {
                                      type: "array",
                                      items: {
                                        type: "string",
                                      },
                                    },
                                    graphId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    compileInputId: {
                                      type: "string",
                                      pattern: "^sci2_b3:[0-9a-f]{32}$",
                                    },
                                    artifactId: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                    cssDigest: {
                                      type: "string",
                                      pattern: "^b3:[0-9a-f]{32}$",
                                    },
                                  },
                                  required: [
                                    "selectedEntries",
                                    "graphId",
                                    "compileInputId",
                                    "artifactId",
                                    "cssDigest",
                                  ],
                                  additionalProperties: false,
                                },
                                artifactDigests: {
                                  type: "array",
                                  items: {
                                    type: "object",
                                    properties: {
                                      storageKey: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      digest: {
                                        type: "string",
                                        pattern: "^b3:[0-9a-f]{32}$",
                                      },
                                    },
                                    required: ["storageKey", "digest"],
                                    additionalProperties: false,
                                  },
                                },
                              },
                              required: [
                                "publicationRef",
                                "versionId",
                                "acceptedHead",
                                "acceptedRevisionId",
                                "acceptedRecordId",
                                "clientImageId",
                                "coldModule",
                                "stylesheetGraph",
                                "artifactDigests",
                              ],
                              additionalProperties: false,
                            },
                          },
                          required: [
                            "format",
                            "promotionCursor",
                            "acceptedHead",
                            "acceptedRevisionId",
                            "acceptedRecordId",
                            "checkpointDigest",
                            "publicationReceipt",
                            "lifecycle",
                            "browserRelease",
                          ],
                          additionalProperties: false,
                        },
                        diagnostics: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              code: {
                                type: "string",
                                minLength: 1,
                                pattern: "^KST_[A-Z0-9_]+$",
                              },
                              fault: {
                                enum: ["user", "system"],
                              },
                              message: {
                                type: "string",
                              },
                              repair: {
                                type: "object",
                                properties: {
                                  id: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                  params: {
                                    type: "object",
                                    properties: {},
                                    additionalProperties: true,
                                  },
                                },
                                required: ["id", "params"],
                                additionalProperties: false,
                              },
                            },
                            required: ["code", "fault", "message", "repair"],
                            additionalProperties: false,
                          },
                        },
                      },
                      required: ["kind", "selection", "record"],
                      additionalProperties: false,
                    },
                    {
                      type: "object",
                      properties: {
                        kind: {
                          const: "held",
                        },
                        selection: {
                          anyOf: [
                            {
                              type: "object",
                              properties: {
                                mode: {
                                  const: "latest",
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              required: ["mode", "generation"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                mode: {
                                  const: "historical",
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                target: {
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
                                origin: {
                                  anyOf: [
                                    {
                                      type: "object",
                                      properties: {
                                        kind: {
                                          const: "revision",
                                        },
                                      },
                                      required: ["kind"],
                                      additionalProperties: false,
                                    },
                                    {
                                      type: "object",
                                      properties: {
                                        kind: {
                                          const: "milestone",
                                        },
                                        milestoneId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        milestoneTitle: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: ["kind", "milestoneId", "milestoneTitle"],
                                      additionalProperties: false,
                                    },
                                  ],
                                },
                              },
                              required: ["mode", "generation", "target", "origin"],
                              additionalProperties: false,
                            },
                          ],
                        },
                        reason: {
                          enum: [
                            "unavailable",
                            "stale-selection",
                            "incompatible",
                            "activation-failed",
                            "promotion-failed",
                          ],
                        },
                        detail: {
                          type: "string",
                        },
                        diagnostics: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              code: {
                                type: "string",
                                minLength: 1,
                                pattern: "^KST_[A-Z0-9_]+$",
                              },
                              fault: {
                                enum: ["user", "system"],
                              },
                              message: {
                                type: "string",
                              },
                              repair: {
                                type: "object",
                                properties: {
                                  id: {
                                    type: "string",
                                    minLength: 1,
                                  },
                                  params: {
                                    type: "object",
                                    properties: {},
                                    additionalProperties: true,
                                  },
                                },
                                required: ["id", "params"],
                                additionalProperties: false,
                              },
                            },
                            required: ["code", "fault", "message", "repair"],
                            additionalProperties: false,
                          },
                        },
                      },
                      required: ["kind", "selection", "reason", "detail"],
                      additionalProperties: false,
                    },
                  ],
                },
                latest: {
                  anyOf: [
                    {
                      type: "null",
                    },
                    {
                      type: "object",
                      properties: {
                        revision: {
                          const: 3,
                        },
                        admissionConfiguration: {
                          type: "object",
                          properties: {
                            defaultExecutor: {
                              anyOf: [
                                {
                                  type: "object",
                                  properties: {
                                    client: { const: "esm" },
                                    server: { const: "esm" },
                                  },
                                  required: ["client", "server"],
                                  additionalProperties: false,
                                },
                                {
                                  type: "object",
                                  properties: {
                                    client: { const: "interpreter" },
                                    server: { enum: ["interpreter", "esm"] },
                                  },
                                  required: ["client", "server"],
                                  additionalProperties: false,
                                },
                              ],
                            },
                            interpreterProfile: {
                              enum: ["strict", "relaxed"],
                            },
                            ssr: {
                              type: "boolean",
                            },
                            candidateDiscoveryMode: {
                              enum: ["nf", "tailwind-scanner"],
                            },
                            catalogCss: {
                              enum: ["prebuilt", "compiled"],
                            },
                            authoredSourceMaps: {
                              type: "boolean",
                            },
                            nodeBuiltinImports: {
                              type: "boolean",
                            },
                            attachmentHooks: {
                              type: "boolean",
                            },
                            runtimeTracking: {
                              const: false,
                            },
                            effectsAnalysis: {
                              const: false,
                            },
                            commit: {
                              const: "autocommit",
                            },
                            databaseEngine: {
                              const: "sqlite",
                            },
                            routing: {
                              type: "object",
                              properties: {
                                directory: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 256,
                                },
                                pages: {
                                  enum: ["files", "explicit"],
                                },
                              },
                              required: ["directory", "pages"],
                              additionalProperties: false,
                            },
                            reactiveJournal: {
                              const: true,
                            },
                          },
                          required: [
                            "defaultExecutor",
                            "interpreterProfile",
                            "ssr",
                            "candidateDiscoveryMode",
                          ],
                          additionalProperties: false,
                        },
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
                        head: {
                          type: "object",
                          properties: {
                            sessionId: {
                              type: "string",
                              minLength: 1,
                            },
                            walEpoch: {
                              type: "string",
                              minLength: 1,
                            },
                            seq: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                            projectId: {
                              type: "string",
                              pattern: "^npr2_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                          },
                          required: ["sessionId", "walEpoch", "seq", "projectId"],
                          additionalProperties: false,
                        },
                        sourceManifestId: {
                          type: "string",
                          pattern: "^sm1_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        projectAssetManifestId: {
                          type: "string",
                          pattern: "^pam1_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        derivedManifestId: {
                          type: "string",
                          pattern: "^dm2_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        normalizedProjectRevisionId: {
                          type: "string",
                          pattern: "^npr2_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        derivationAuthority: {
                          type: "object",
                          properties: {
                            kind: {
                              const: "derivation-context",
                            },
                            derivationContextId: {
                              type: "string",
                              pattern: "^dc1_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                          },
                          required: ["kind", "derivationContextId"],
                          additionalProperties: false,
                        },
                        admission: {
                          type: "object",
                          properties: {
                            revision: {
                              const: 3,
                            },
                            proofId: {
                              type: "string",
                              pattern: "^aap3_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            preparedRevisionId: {
                              type: "string",
                              pattern: "^prep3_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            assessment: {
                              type: "object",
                              properties: {
                                kind: {
                                  const: "admission-assessment",
                                },
                                admissionAssessmentId: {
                                  type: "string",
                                  pattern: "^aa2_b3:[0-9a-f]{32}$",
                                  minLength: 1,
                                },
                              },
                              required: ["kind", "admissionAssessmentId"],
                              additionalProperties: false,
                            },
                            confirmationId: {
                              type: "string",
                              minLength: 1,
                            },
                            rowRules: {
                              type: "array",
                              minItems: 1,
                              items: {
                                anyOf: [
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "map-value",
                                      },
                                      to: {
                                        type: "string",
                                      },
                                    },
                                    required: ["misfit", "action", "to"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "set-value",
                                      },
                                      value: {
                                        type: ["string", "number", "boolean", "array", "object"],
                                      },
                                    },
                                    required: ["misfit", "action", "value"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "delete-rows",
                                      },
                                    },
                                    required: ["misfit", "action"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "remove-value",
                                      },
                                    },
                                    required: ["misfit", "action"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "keep-one",
                                      },
                                    },
                                    required: ["misfit", "action"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "delete-retained-column",
                                      },
                                    },
                                    required: ["misfit", "action"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      misfit: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      action: {
                                        const: "delete-removed",
                                      },
                                    },
                                    required: ["misfit", "action"],
                                    additionalProperties: false,
                                  },
                                ],
                              },
                            },
                            renames: {
                              type: "array",
                              minItems: 1,
                              items: {
                                anyOf: [
                                  {
                                    type: "object",
                                    properties: {
                                      kind: {
                                        const: "entity",
                                      },
                                      from: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      to: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                    },
                                    required: ["kind", "from", "to"],
                                    additionalProperties: false,
                                  },
                                  {
                                    type: "object",
                                    properties: {
                                      kind: {
                                        const: "field",
                                      },
                                      entity: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      from: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      to: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                    },
                                    required: ["kind", "entity", "from", "to"],
                                    additionalProperties: false,
                                  },
                                ],
                              },
                            },
                          },
                          required: ["revision", "proofId", "preparedRevisionId", "assessment"],
                          additionalProperties: false,
                        },
                        authoredSites: {
                          type: "object",
                          properties: {
                            rosterId: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            correspondenceId: {
                              type: "string",
                              pattern: "^pci1_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            lineageWitnessIds: {
                              type: "array",
                              items: {
                                type: "string",
                                pattern: "^aslw1_b3:[0-9a-f]{32}$",
                                minLength: 1,
                              },
                              uniqueItems: true,
                              maxItems: 65536,
                            },
                          },
                          required: ["rosterId", "lineageWitnessIds"],
                          additionalProperties: false,
                        },
                        ecosystem: {
                          type: "object",
                          properties: {
                            revision: {
                              const: 1,
                            },
                            ecosystemCandidateDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            installedGraphIdentity: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            sortedRequestedSpecifiers: {
                              type: "array",
                              items: {
                                type: "string",
                                minLength: 1,
                              },
                              uniqueItems: true,
                            },
                            baseClientLibraryHash: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            ecosystemModuleHash: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            ecosystemModuleUrl: {
                              type: "string",
                              minLength: 1,
                            },
                          },
                          required: [
                            "revision",
                            "ecosystemCandidateDigest",
                            "installedGraphIdentity",
                            "sortedRequestedSpecifiers",
                            "baseClientLibraryHash",
                            "ecosystemModuleHash",
                            "ecosystemModuleUrl",
                          ],
                          additionalProperties: false,
                        },
                        clientArtifactAuthorityId: {
                          type: "string",
                          pattern: "^b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        serverArtifactAuthorityId: {
                          type: "string",
                          pattern: "^b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                        styleRoot: {
                          type: "object",
                          properties: {
                            kind: {
                              const: "accepted-style-state",
                            },
                            acceptedStyleStateId: {
                              type: "string",
                              pattern: "^ass1_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                          },
                          required: ["kind", "acceptedStyleStateId"],
                          additionalProperties: false,
                        },
                        deliveryIntentId: {
                          type: "string",
                          pattern: "^pdi4_b3:[0-9a-f]{32}$",
                          minLength: 1,
                        },
                      },
                      required: [
                        "revision",
                        "admissionConfiguration",
                        "acceptedRevisionId",
                        "acceptedRecordId",
                        "head",
                        "sourceManifestId",
                        "projectAssetManifestId",
                        "derivedManifestId",
                        "normalizedProjectRevisionId",
                        "derivationAuthority",
                        "admission",
                        "authoredSites",
                        "clientArtifactAuthorityId",
                        "serverArtifactAuthorityId",
                      ],
                      additionalProperties: false,
                    },
                  ],
                },
                project: {
                  type: "object",
                  properties: {
                    statusRevision: {
                      const: 8,
                    },
                    project: {
                      const: "ready",
                    },
                    data: {
                      type: "object",
                      properties: {
                        cleanup: {
                          type: "object",
                          properties: {
                            plans: {
                              anyOf: [
                                {
                                  type: "null",
                                },
                                {
                                  type: "array",
                                  items: {
                                    type: "object",
                                    properties: {
                                      revision: {
                                        const: 1,
                                      },
                                      cleanupId: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      entity: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      scope: {
                                        enum: ["columns", "entity"],
                                      },
                                      columns: {
                                        type: "array",
                                        items: {
                                          type: "object",
                                          properties: {
                                            field: {
                                              type: "string",
                                            },
                                            physical: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                          },
                                          required: ["field", "physical"],
                                          additionalProperties: false,
                                        },
                                      },
                                    },
                                    required: [
                                      "revision",
                                      "cleanupId",
                                      "entity",
                                      "scope",
                                      "columns",
                                    ],
                                    additionalProperties: false,
                                  },
                                },
                              ],
                            },
                            operation: {
                              anyOf: [
                                {
                                  type: "null",
                                },
                                {
                                  type: "object",
                                  properties: {
                                    revision: {
                                      const: 1,
                                    },
                                    outcome: {
                                      enum: [
                                        "refused",
                                        "stale",
                                        "confirmation-required",
                                        "unknown",
                                        "completed",
                                        "waiting",
                                        "not-eligible",
                                      ],
                                    },
                                    operationId: {
                                      anyOf: [
                                        {
                                          type: "null",
                                        },
                                        {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      ],
                                    },
                                    preview: {
                                      anyOf: [
                                        {
                                          type: "null",
                                        },
                                        {
                                          type: "object",
                                          properties: {
                                            projectRoot: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            database: {
                                              type: "object",
                                              properties: {
                                                kind: {
                                                  enum: ["pglite", "postgres-managed", "sqlite"],
                                                },
                                                identity: {
                                                  type: "string",
                                                  minLength: 1,
                                                },
                                              },
                                              required: ["kind", "identity"],
                                              additionalProperties: false,
                                            },
                                            acceptedRevisionId: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            acceptedRecordId: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            activeVersionId: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            activeManifestDigest: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            workspaceRevision: {
                                              type: "string",
                                              minLength: 1,
                                            },
                                            plan: {
                                              type: "object",
                                              properties: {
                                                revision: {
                                                  const: 1,
                                                },
                                                cleanupId: {
                                                  type: "string",
                                                  minLength: 1,
                                                },
                                                entity: {
                                                  type: "string",
                                                  minLength: 1,
                                                },
                                                scope: {
                                                  enum: ["columns", "entity"],
                                                },
                                                columns: {
                                                  type: "array",
                                                  items: {
                                                    type: "object",
                                                    properties: {
                                                      field: {
                                                        type: "string",
                                                      },
                                                      physical: {
                                                        type: "string",
                                                        minLength: 1,
                                                      },
                                                    },
                                                    required: ["field", "physical"],
                                                    additionalProperties: false,
                                                  },
                                                },
                                              },
                                              required: [
                                                "revision",
                                                "cleanupId",
                                                "entity",
                                                "scope",
                                                "columns",
                                              ],
                                              additionalProperties: false,
                                            },
                                            blockingRevisions: {
                                              type: "array",
                                              items: {
                                                type: "string",
                                              },
                                            },
                                            dataLossWarning: {
                                              type: "string",
                                            },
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
                                      ],
                                    },
                                    diagnostics: {
                                      type: "array",
                                      items: {
                                        type: "object",
                                        properties: {
                                          code: {
                                            type: "string",
                                            minLength: 1,
                                            pattern: "^KST_[A-Z0-9_]+$",
                                          },
                                          fault: {
                                            enum: ["user", "system"],
                                          },
                                          message: {
                                            type: "string",
                                          },
                                          node: {
                                            type: "string",
                                          },
                                          file: {
                                            type: "string",
                                          },
                                          line: {
                                            type: "integer",
                                            minimum: 0,
                                            maximum: 9007199254740991,
                                          },
                                          col: {
                                            type: "integer",
                                            minimum: 0,
                                            maximum: 9007199254740991,
                                          },
                                          expected: {
                                            type: "string",
                                          },
                                          actual: {
                                            type: "string",
                                          },
                                          tsCode: {
                                            type: "integer",
                                            minimum: 0,
                                            maximum: 9007199254740991,
                                          },
                                          params: {
                                            type: "object",
                                            properties: {},
                                            additionalProperties: true,
                                          },
                                          repair: {
                                            type: "object",
                                            properties: {
                                              id: {
                                                type: "string",
                                                minLength: 1,
                                              },
                                              params: {
                                                type: "object",
                                                properties: {},
                                                additionalProperties: true,
                                              },
                                            },
                                            required: ["id"],
                                            additionalProperties: false,
                                          },
                                        },
                                        required: ["code", "fault", "message"],
                                        additionalProperties: false,
                                      },
                                    },
                                  },
                                  required: [
                                    "revision",
                                    "outcome",
                                    "operationId",
                                    "preview",
                                    "diagnostics",
                                  ],
                                  additionalProperties: false,
                                },
                              ],
                            },
                          },
                          required: ["plans", "operation"],
                          additionalProperties: false,
                        },
                        database: {
                          type: "object",
                          properties: {
                            kind: {
                              enum: ["pglite", "postgres-managed", "sqlite"],
                            },
                            state: {
                              enum: ["running", "preparing", "configured-not-started", "stopped"],
                            },
                          },
                          required: ["kind", "state"],
                          additionalProperties: false,
                        },
                      },
                      required: ["cleanup", "database"],
                      additionalProperties: false,
                    },
                    configuration: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            state: {
                              const: "current",
                            },
                            activeDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                          },
                          required: ["state", "activeDigest"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            state: {
                              const: "restart-required",
                            },
                            activeDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                            observedDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                          },
                          required: ["state", "activeDigest", "observedDigest"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            state: {
                              const: "invalid",
                            },
                            activeDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                          },
                          required: ["state", "activeDigest"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    session: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "needs-bootstrap",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "accepted",
                            },
                            head: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                          },
                          required: ["kind", "head"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    saved: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "absent",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "unavailable",
                            },
                            reason: {
                              enum: ["service-stopped", "not-observed"],
                            },
                          },
                          required: ["kind", "reason"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "captured",
                            },
                            revision: {
                              type: "object",
                              properties: {
                                attachmentId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                bindingIncarnation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                contentId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: [
                                "attachmentId",
                                "bindingIncarnation",
                                "generation",
                                "contentId",
                              ],
                              additionalProperties: false,
                            },
                          },
                          required: ["kind", "revision"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    acknowledgement: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "absent",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "present",
                            },
                            acknowledgement: {
                              type: "object",
                              properties: {
                                attachmentId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                contentId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                head: {
                                  type: "object",
                                  properties: {
                                    sessionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    walEpoch: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    seq: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    projectId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                  },
                                  required: ["sessionId", "walEpoch", "seq", "projectId"],
                                  additionalProperties: false,
                                },
                                sourceCount: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              required: [
                                "attachmentId",
                                "generation",
                                "contentId",
                                "head",
                                "sourceCount",
                              ],
                              additionalProperties: false,
                            },
                          },
                          required: ["kind", "acknowledgement"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    sourceSynchronization: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "not-applicable",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "held",
                            },
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                          },
                          required: ["kind", "acceptedHead"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "synchronized",
                            },
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                            generation: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                            contentId: {
                              type: "string",
                              minLength: 1,
                            },
                            sourceCount: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                          },
                          required: [
                            "kind",
                            "acceptedHead",
                            "generation",
                            "contentId",
                            "sourceCount",
                          ],
                          additionalProperties: false,
                        },
                      ],
                    },
                    correspondence: {
                      enum: ["held", "synchronized", "unattached", "mismatch"],
                    },
                    bindingMode: {
                      enum: [
                        "unattached",
                        "bootstrap",
                        "filesystem-writer",
                        "idle-hold",
                        "agent-writer",
                      ],
                    },
                    bindingPhase: {
                      enum: [
                        "held",
                        "invalid",
                        "attaching",
                        "synced",
                        "paused",
                        "deriving",
                        "awaiting-confirmation",
                        "awaiting-save",
                        "promoting",
                        "observing",
                        "source-origin-unknown",
                        "ack-required",
                        "detached",
                      ],
                    },
                    confirmation: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "required",
                            },
                            patchId: {
                              type: "string",
                              minLength: 1,
                            },
                            candidateKey: {
                              type: "object",
                              properties: {
                                workspace: {
                                  type: "object",
                                  properties: {
                                    attachmentId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    bindingIncarnation: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    generation: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    contentId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                  },
                                  required: [
                                    "attachmentId",
                                    "bindingIncarnation",
                                    "generation",
                                    "contentId",
                                  ],
                                  additionalProperties: false,
                                },
                                head: {
                                  type: "object",
                                  properties: {
                                    sessionId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    walEpoch: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    seq: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    projectId: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                  },
                                  required: ["sessionId", "walEpoch", "seq", "projectId"],
                                  additionalProperties: false,
                                },
                                derivationFingerprint: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["workspace", "head", "derivationFingerprint"],
                              additionalProperties: false,
                            },
                          },
                          required: ["kind", "patchId", "candidateKey"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "agent-working-draft",
                            },
                            operations: {
                              type: "array",
                              items: {
                                type: "object",
                                properties: {
                                  operationId: {
                                    type: "string",
                                    pattern: "^ati1_b3:[0-9a-f]{32}$",
                                    minLength: 1,
                                  },
                                  basis: {
                                    type: "object",
                                    properties: {
                                      sessionId: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      walEpoch: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                      seq: {
                                        type: "integer",
                                        minimum: 0,
                                        maximum: 9007199254740991,
                                      },
                                      projectId: {
                                        type: "string",
                                        minLength: 1,
                                      },
                                    },
                                    required: ["sessionId", "walEpoch", "seq", "projectId"],
                                    additionalProperties: false,
                                  },
                                  classification: {
                                    type: "object",
                                    properties: {
                                      reasons: {
                                        type: "array",
                                        items: {
                                          type: "string",
                                        },
                                        minItems: 1,
                                      },
                                    },
                                    required: ["reasons"],
                                    additionalProperties: false,
                                  },
                                },
                                required: ["operationId", "basis", "classification"],
                                additionalProperties: false,
                              },
                              minItems: 1,
                            },
                          },
                          required: ["kind", "operations"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "database-cleanup",
                            },
                            operationId: {
                              type: "string",
                              minLength: 1,
                            },
                          },
                          required: ["kind", "operationId"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    delivery: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "pending",
                            },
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
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                            stage: {
                              enum: [
                                "source-synchronizing",
                                "publication-pending",
                                "lifecycle-pending",
                                "promotion-pending",
                              ],
                            },
                          },
                          required: [
                            "kind",
                            "acceptedRevisionId",
                            "acceptedRecordId",
                            "acceptedHead",
                            "stage",
                          ],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "held",
                            },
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
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                            stage: {
                              enum: [
                                "source-synchronizing",
                                "publication-pending",
                                "lifecycle-pending",
                                "promotion-pending",
                              ],
                            },
                            diagnostic: {
                              type: "object",
                              properties: {
                                code: {
                                  type: "string",
                                  minLength: 1,
                                  pattern: "^KST_[A-Z0-9_]+$",
                                },
                                fault: {
                                  enum: ["user", "system"],
                                },
                                message: {
                                  type: "string",
                                },
                                repair: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                    },
                                    params: {
                                      type: "object",
                                      properties: {},
                                      additionalProperties: {
                                        anyOf: [
                                          {
                                            type: "null",
                                          },
                                          {
                                            type: "string",
                                          },
                                          {
                                            type: "number",
                                          },
                                          {
                                            const: false,
                                          },
                                          {
                                            const: true,
                                          },
                                          {
                                            type: "array",
                                            items: {
                                              type: "string",
                                            },
                                          },
                                        ],
                                      },
                                    },
                                  },
                                  required: ["id", "params"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["code", "fault", "message"],
                              additionalProperties: false,
                            },
                          },
                          required: [
                            "kind",
                            "acceptedRevisionId",
                            "acceptedRecordId",
                            "acceptedHead",
                            "stage",
                            "diagnostic",
                          ],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "served",
                            },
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
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                          },
                          required: [
                            "kind",
                            "acceptedRevisionId",
                            "acceptedRecordId",
                            "acceptedHead",
                          ],
                          additionalProperties: false,
                        },
                      ],
                    },
                    baselineCost: {
                      anyOf: [
                        {
                          type: "null",
                        },
                        {
                          type: "object",
                          properties: {
                            revision: {
                              const: 1,
                            },
                            capture: {
                              anyOf: [
                                {
                                  type: "null",
                                },
                                {
                                  type: "object",
                                  properties: {
                                    kind: {
                                      const: "capture",
                                    },
                                    fullCapture: {
                                      const: true,
                                    },
                                    filesEnumerated: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    bytesEnumerated: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    filesRead: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    bytesRead: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    filesHashed: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    bytesHashed: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    operation: {
                                      enum: ["observation", "capture"],
                                    },
                                    durationMs: {
                                      type: "number",
                                      minimum: 0,
                                    },
                                    outcome: {
                                      enum: [
                                        "accepted",
                                        "unchanged",
                                        "held",
                                        "cancelled",
                                        "failed",
                                        "success",
                                        "obsolete",
                                        "reproducible-failure",
                                        "transient-failure",
                                        "rejected",
                                      ],
                                    },
                                  },
                                  required: [
                                    "kind",
                                    "fullCapture",
                                    "filesEnumerated",
                                    "bytesEnumerated",
                                    "filesRead",
                                    "bytesRead",
                                    "filesHashed",
                                    "bytesHashed",
                                    "operation",
                                    "durationMs",
                                    "outcome",
                                  ],
                                  additionalProperties: false,
                                },
                              ],
                            },
                            derivation: {
                              anyOf: [
                                {
                                  type: "null",
                                },
                                {
                                  type: "object",
                                  properties: {
                                    kind: {
                                      const: "derivation",
                                    },
                                    fullDerivation: {
                                      const: true,
                                    },
                                    filesParsed: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    filesNormalized: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    filesReconciled: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                    durationMs: {
                                      type: "number",
                                      minimum: 0,
                                    },
                                    outcome: {
                                      enum: [
                                        "accepted",
                                        "unchanged",
                                        "held",
                                        "cancelled",
                                        "failed",
                                        "success",
                                        "obsolete",
                                        "reproducible-failure",
                                        "transient-failure",
                                        "rejected",
                                      ],
                                    },
                                  },
                                  required: [
                                    "kind",
                                    "fullDerivation",
                                    "filesParsed",
                                    "filesNormalized",
                                    "filesReconciled",
                                    "durationMs",
                                    "outcome",
                                  ],
                                  additionalProperties: false,
                                },
                              ],
                            },
                          },
                          required: ["revision", "capture", "derivation"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    application: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "inactive",
                            },
                            lifecycleState: {
                              enum: ["absent", "stopped", "service-stopped"],
                            },
                            lifecycleGeneration: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                          },
                          required: ["kind", "lifecycleState", "lifecycleGeneration"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "active",
                            },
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
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                            publicationRef: {
                              type: "string",
                              pattern: "^pp1_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            versionId: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                            lifecycleGeneration: {
                              type: "integer",
                              minimum: 1,
                              maximum: 9007199254740991,
                            },
                            manifestDigest: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            endpoint: {
                              type: "object",
                              properties: {
                                host: {
                                  const: "127.0.0.1",
                                },
                                port: {
                                  type: "integer",
                                  minimum: 1,
                                  maximum: 65535,
                                },
                              },
                              required: ["host", "port"],
                              additionalProperties: false,
                            },
                          },
                          required: [
                            "kind",
                            "acceptedRevisionId",
                            "acceptedRecordId",
                            "acceptedHead",
                            "publicationRef",
                            "versionId",
                            "lifecycleGeneration",
                            "manifestDigest",
                            "endpoint",
                          ],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "unavailable",
                            },
                            reason: {
                              enum: ["not-composed", "authority-failed"],
                            },
                          },
                          required: ["kind", "reason"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    promotion: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "served",
                            },
                            availability: {
                              enum: ["active", "durable-prior"],
                            },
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
                            acceptedHead: {
                              type: "object",
                              properties: {
                                sessionId: {
                                  type: "string",
                                  minLength: 1,
                                },
                                walEpoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                projectId: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["sessionId", "walEpoch", "seq", "projectId"],
                              additionalProperties: false,
                            },
                            promotionCursor: {
                              type: "object",
                              properties: {
                                epoch: {
                                  type: "string",
                                  minLength: 1,
                                },
                                seq: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              required: ["epoch", "seq"],
                              additionalProperties: false,
                            },
                            publicationRef: {
                              type: "string",
                              pattern: "^pp1_b3:[0-9a-f]{32}$",
                              minLength: 1,
                            },
                            versionId: {
                              type: "string",
                              pattern: "^b3:[0-9a-f]{32}$",
                            },
                            clientImageId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
                          },
                          required: [
                            "kind",
                            "availability",
                            "acceptedRevisionId",
                            "acceptedRecordId",
                            "acceptedHead",
                            "promotionCursor",
                            "publicationRef",
                            "versionId",
                            "clientImageId",
                          ],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "unavailable",
                            },
                            reason: {
                              enum: ["not-composed", "authority-failed"],
                            },
                          },
                          required: ["kind", "reason"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    agent: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "none",
                            },
                          },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: {
                              const: "attached",
                            },
                            count: {
                              type: "integer",
                              minimum: 0,
                              maximum: 9007199254740991,
                            },
                            presets: {
                              type: "object",
                              properties: {
                                standard: {
                                  type: "integer",
                                  minimum: 1,
                                  maximum: 9007199254740991,
                                },
                                reduced: {
                                  type: "integer",
                                  minimum: 1,
                                  maximum: 9007199254740991,
                                },
                                program: {
                                  type: "integer",
                                  minimum: 1,
                                  maximum: 9007199254740991,
                                },
                              },
                              additionalProperties: false,
                            },
                            attachmentIds: {
                              type: "array",
                              items: {
                                type: "string",
                              },
                            },
                          },
                          required: ["kind", "count", "presets", "attachmentIds"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    diagnostics: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          code: {
                            type: "string",
                            minLength: 1,
                            pattern: "^KST_[A-Z0-9_]+$",
                          },
                          fault: {
                            enum: ["user", "system"],
                          },
                          message: {
                            type: "string",
                          },
                          repair: {
                            type: "object",
                            properties: {
                              id: {
                                type: "string",
                                minLength: 1,
                              },
                              params: {
                                type: "object",
                                properties: {},
                                additionalProperties: {
                                  anyOf: [
                                    {
                                      type: "null",
                                    },
                                    {
                                      type: "string",
                                    },
                                    {
                                      type: "number",
                                    },
                                    {
                                      const: false,
                                    },
                                    {
                                      const: true,
                                    },
                                    {
                                      type: "array",
                                      items: {
                                        type: "string",
                                      },
                                    },
                                  ],
                                },
                              },
                            },
                            required: ["id", "params"],
                            additionalProperties: false,
                          },
                        },
                        required: ["code", "fault", "message"],
                        additionalProperties: false,
                      },
                    },
                    viewing: {
                      type: "object",
                      properties: {
                        selection: {
                          anyOf: [
                            {
                              type: "object",
                              properties: {
                                mode: {
                                  const: "latest",
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              required: ["mode", "generation"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                mode: {
                                  const: "historical",
                                },
                                generation: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                target: {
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
                                origin: {
                                  anyOf: [
                                    {
                                      type: "object",
                                      properties: {
                                        kind: {
                                          const: "revision",
                                        },
                                      },
                                      required: ["kind"],
                                      additionalProperties: false,
                                    },
                                    {
                                      type: "object",
                                      properties: {
                                        kind: {
                                          const: "milestone",
                                        },
                                        milestoneId: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                        milestoneTitle: {
                                          type: "string",
                                          minLength: 1,
                                        },
                                      },
                                      required: ["kind", "milestoneId", "milestoneTitle"],
                                      additionalProperties: false,
                                    },
                                  ],
                                },
                              },
                              required: ["mode", "generation", "target", "origin"],
                              additionalProperties: false,
                            },
                          ],
                        },
                        activation: {
                          anyOf: [
                            {
                              type: "null",
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  const: "active",
                                },
                              },
                              required: ["kind"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  const: "held",
                                },
                                reason: {
                                  type: "string",
                                },
                                detail: {
                                  type: "string",
                                },
                              },
                              required: ["kind", "reason", "detail"],
                              additionalProperties: false,
                            },
                          ],
                        },
                      },
                      required: ["selection", "activation"],
                      additionalProperties: false,
                    },
                  },
                  required: [
                    "statusRevision",
                    "project",
                    "data",
                    "configuration",
                    "session",
                    "saved",
                    "acknowledgement",
                    "sourceSynchronization",
                    "correspondence",
                    "bindingMode",
                    "bindingPhase",
                    "confirmation",
                    "delivery",
                    "baselineCost",
                    "application",
                    "promotion",
                    "agent",
                    "diagnostics",
                  ],
                  additionalProperties: false,
                },
              },
              required: [
                "shortLength",
                "incarnation",
                "selection",
                "activation",
                "latest",
                "project",
              ],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ["revision", "outcome", "value"],
      additionalProperties: false,
    },
  ],
} as const;

export const UPDATE_HISTORY_RESULT_SCHEMA_V1 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        revision: { const: 2 },
        outcome: { const: "refused" },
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
                required: ["id", "params"],
                additionalProperties: false,
              },
            },
            required: ["code", "fault", "message", "repair"],
            additionalProperties: false,
          },
        },
      },
      required: ["revision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        revision: { const: 2 },
        outcome: { const: "served" },
        value: {
          type: "object",
          properties: {
            observationVersion: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            changed: { type: "boolean" },
            value: {
              anyOf: [
                { $ref: "#/$defs/ProjectMilestoneSummaryV1_11" },
                { $ref: "#/$defs/RevisionAnnotationV1_16" },
                {
                  type: "object",
                  properties: {
                    deletedMilestoneId: { type: "string" },
                    ungroupedCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                  },
                  required: ["deletedMilestoneId", "ungroupedCount"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    defaultMilestoneId: { anyOf: [{ type: "null" }, { type: "string" }] },
                  },
                  required: ["defaultMilestoneId"],
                  additionalProperties: false,
                },
              ],
            },
          },
          required: ["observationVersion", "changed", "value"],
          additionalProperties: false,
        },
      },
      required: ["revision", "outcome", "value"],
      additionalProperties: false,
    },
  ],
  $defs: {
    ProjectMilestoneSummaryV1_11: {
      type: "object",
      properties: {
        returnTargetSequence: {
          anyOf: [{ type: "null" }, { type: "integer", minimum: 0, maximum: 9007199254740991 }],
        },
        memberCount: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        revision: { const: 1 },
        id: { type: "string", minLength: 1 },
        title: { type: "string", minLength: 1, maxLength: 256 },
        description: { anyOf: [{ type: "null" }, { type: "string" }] },
        status: { $ref: "#/$defs/Object_13" },
        returnTarget: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_15" }],
        },
        version: { type: "integer", minimum: 0, maximum: 9007199254740991 },
      },
      required: [
        "returnTargetSequence",
        "memberCount",
        "revision",
        "id",
        "title",
        "description",
        "status",
        "returnTarget",
        "version",
      ],
      additionalProperties: false,
    },
    Object_13: { enum: ["open", "completed"] },
    AcceptedProjectRevisionSelectorV2_15: {
      type: "object",
      properties: {
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
      },
      required: ["acceptedRevisionId", "acceptedRecordId"],
      additionalProperties: false,
    },
    RevisionAnnotationV1_16: {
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
        accepted: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_15" },
        version: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        restoreProvenance: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_18" }, { $ref: "#/$defs/Object_20" }],
        },
        title: { type: "string", minLength: 1, maxLength: 1024 },
        description: { anyOf: [{ type: "null" }, { type: "string" }] },
        milestoneId: { anyOf: [{ type: "null" }, { type: "string", minLength: 1 }] },
        titleSource: { $ref: "#/$defs/Object_21" },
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
    Object_18: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1 },
        kind: { const: "revision" },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_15" },
        targetTitle: { type: "string", minLength: 1 },
      },
      required: ["targetSequence", "kind", "target"],
      additionalProperties: false,
    },
    Object_20: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1 },
        kind: { const: "milestone" },
        milestoneId: { type: "string", minLength: 1 },
        milestoneTitle: { type: "string", minLength: 1 },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_15" },
      },
      required: ["targetSequence", "kind", "milestoneId", "milestoneTitle", "target"],
      additionalProperties: false,
    },
    Object_21: { enum: ["supplied", "generated"] },
  },
} as const;

export const VIEW_REVISION_RESULT_SCHEMA_V1 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        revision: { const: 2 },
        outcome: { const: "refused" },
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
                required: ["id", "params"],
                additionalProperties: false,
              },
            },
            required: ["code", "fault", "message", "repair"],
            additionalProperties: false,
          },
        },
      },
      required: ["revision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        revision: { const: 2 },
        outcome: { const: "served" },
        value: {
          type: "object",
          properties: {
            selection: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    mode: { const: "latest" },
                    generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                  },
                  required: ["mode", "generation"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    mode: { const: "historical" },
                    generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                    target: {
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
                    origin: {
                      anyOf: [
                        {
                          type: "object",
                          properties: { kind: { const: "revision" } },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: { const: "milestone" },
                            milestoneId: { type: "string", minLength: 1 },
                            milestoneTitle: { type: "string", minLength: 1 },
                          },
                          required: ["kind", "milestoneId", "milestoneTitle"],
                          additionalProperties: false,
                        },
                      ],
                    },
                  },
                  required: ["mode", "generation", "target", "origin"],
                  additionalProperties: false,
                },
              ],
            },
            targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            currentSelection: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    mode: { const: "latest" },
                    generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                  },
                  required: ["mode", "generation"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    mode: { const: "historical" },
                    generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                    target: {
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
                    origin: {
                      anyOf: [
                        {
                          type: "object",
                          properties: { kind: { const: "revision" } },
                          required: ["kind"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: { const: "milestone" },
                            milestoneId: { type: "string", minLength: 1 },
                            milestoneTitle: { type: "string", minLength: 1 },
                          },
                          required: ["kind", "milestoneId", "milestoneTitle"],
                          additionalProperties: false,
                        },
                      ],
                    },
                  },
                  required: ["mode", "generation", "target", "origin"],
                  additionalProperties: false,
                },
              ],
            },
            activation: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    kind: { const: "active" },
                    selection: {
                      anyOf: [
                        {
                          type: "object",
                          properties: {
                            mode: { const: "latest" },
                            generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                          },
                          required: ["mode", "generation"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            mode: { const: "historical" },
                            generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                            target: {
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
                            origin: {
                              anyOf: [
                                {
                                  type: "object",
                                  properties: { kind: { const: "revision" } },
                                  required: ["kind"],
                                  additionalProperties: false,
                                },
                                {
                                  type: "object",
                                  properties: {
                                    kind: { const: "milestone" },
                                    milestoneId: { type: "string", minLength: 1 },
                                    milestoneTitle: { type: "string", minLength: 1 },
                                  },
                                  required: ["kind", "milestoneId", "milestoneTitle"],
                                  additionalProperties: false,
                                },
                              ],
                            },
                          },
                          required: ["mode", "generation", "target", "origin"],
                          additionalProperties: false,
                        },
                      ],
                    },
                    record: { $ref: "#/$defs/ProjectPromotionRecord_20" },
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
                              params: { $ref: "#/$defs/Readonly_7" },
                            },
                            required: ["id", "params"],
                            additionalProperties: false,
                          },
                        },
                        required: ["code", "fault", "message", "repair"],
                        additionalProperties: false,
                      },
                    },
                  },
                  required: ["kind", "selection", "record"],
                  additionalProperties: false,
                },
                { $ref: "#/$defs/Object_44" },
                { const: "superseded" },
                { const: "replayed" },
              ],
            },
          },
          required: ["selection", "activation"],
          additionalProperties: false,
        },
      },
      required: ["revision", "outcome", "value"],
      additionalProperties: false,
    },
  ],
  $defs: {
    ProjectPromotionRecord_20: {
      type: "object",
      properties: {
        format: { const: 2 },
        promotionCursor: { $ref: "#/$defs/ProjectPromotionCursor_21" },
        selection: { anyOf: [{ $ref: "#/$defs/Object_11" }, { $ref: "#/$defs/Object_12" }] },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_22" },
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
        checkpointDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        publicationReceipt: { $ref: "#/$defs/ProjectPublicationReceipt_23" },
        lifecycle: { $ref: "#/$defs/ProjectPromotionLifecycleBinding_35" },
        browserRelease: { $ref: "#/$defs/ProjectBrowserRelease_42" },
      },
      required: [
        "format",
        "promotionCursor",
        "acceptedHead",
        "acceptedRevisionId",
        "acceptedRecordId",
        "checkpointDigest",
        "publicationReceipt",
        "lifecycle",
        "browserRelease",
      ],
      additionalProperties: false,
    },
    ProjectPromotionCursor_21: {
      type: "object",
      properties: {
        epoch: { type: "string", minLength: 1 },
        seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
      },
      required: ["epoch", "seq"],
      additionalProperties: false,
    },
    Object_11: {
      type: "object",
      properties: {
        mode: { const: "latest" },
        generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
      },
      required: ["mode", "generation"],
      additionalProperties: false,
    },
    Object_12: {
      type: "object",
      properties: {
        mode: { const: "historical" },
        generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_13" },
        origin: { anyOf: [{ $ref: "#/$defs/Object_15" }, { $ref: "#/$defs/Object_16" }] },
      },
      required: ["mode", "generation", "target", "origin"],
      additionalProperties: false,
    },
    AcceptedProjectRevisionSelectorV2_13: {
      type: "object",
      properties: {
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
      },
      required: ["acceptedRevisionId", "acceptedRecordId"],
      additionalProperties: false,
    },
    Object_15: {
      type: "object",
      properties: { kind: { const: "revision" } },
      required: ["kind"],
      additionalProperties: false,
    },
    Object_16: {
      type: "object",
      properties: {
        kind: { const: "milestone" },
        milestoneId: { type: "string", minLength: 1 },
        milestoneTitle: { type: "string", minLength: 1 },
      },
      required: ["kind", "milestoneId", "milestoneTitle"],
      additionalProperties: false,
    },
    FinalProjectHeadRefV2_22: {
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
    ProjectPublicationReceipt_23: {
      type: "object",
      properties: {
        publicationRef: { type: "string", pattern: "^pp1_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_22" },
        checkpointDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        projectId: { type: "string", minLength: 1 },
        carrier: { $ref: "#/$defs/ProjectPublicationCarrier_25" },
        clientImageId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        coldModule: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/ProjectPublicationClientModule_26" }],
        },
        styleAuthorityDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        stylesheetGraph: { $ref: "#/$defs/ProjectPublicationStylesheetGraph_27" },
        compilerInputs: { $ref: "#/$defs/ProjectPublicationCompilerInputs_29" },
        artifactDigests: { $ref: "#/$defs/ReadonlyArray_32" },
        builderInputDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        versionId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        sourceOnly: { $ref: "#/$defs/ProjectSourceOnlyAbsence_34" },
      },
      required: [
        "publicationRef",
        "acceptedHead",
        "checkpointDigest",
        "projectId",
        "carrier",
        "clientImageId",
        "coldModule",
        "styleAuthorityDigest",
        "stylesheetGraph",
        "compilerInputs",
        "artifactDigests",
        "builderInputDigest",
        "versionId",
        "sourceOnly",
      ],
      additionalProperties: false,
    },
    ProjectPublicationCarrier_25: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, maxLength: 4096 },
        moduleId: { type: "string", minLength: 1 },
      },
      required: ["path", "moduleId"],
      additionalProperties: false,
    },
    ProjectPublicationClientModule_26: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 1 },
        hash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
      },
      required: ["url", "hash"],
      additionalProperties: false,
    },
    ProjectPublicationStylesheetGraph_27: {
      type: "object",
      properties: {
        selectedEntries: { $ref: "#/$defs/ReadonlyArray_28" },
        graphId: { type: "string", minLength: 1 },
        compileInputId: { type: "string", pattern: "^sci2_b3:[0-9a-f]{32}$" },
        artifactId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        cssDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
      },
      required: ["selectedEntries", "graphId", "compileInputId", "artifactId", "cssDigest"],
      additionalProperties: false,
    },
    ReadonlyArray_28: { type: "array", items: { type: "string" } },
    ProjectPublicationCompilerInputs_29: {
      type: "object",
      properties: {
        installedGraphIdentity: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        sortedRequestedSpecifiers: { $ref: "#/$defs/ReadonlyArray_28" },
        baseClientLibraryHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        ecosystemCandidateDigest: {
          anyOf: [{ type: "null" }, { type: "string", pattern: "^b3:[0-9a-f]{32}$" }],
        },
        ecosystemModuleHash: {
          anyOf: [{ type: "null" }, { type: "string", pattern: "^b3:[0-9a-f]{32}$" }],
        },
        ecosystemModuleUrl: { anyOf: [{ type: "null" }, { type: "string" }] },
        browserShellDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
      },
      required: [
        "installedGraphIdentity",
        "sortedRequestedSpecifiers",
        "baseClientLibraryHash",
        "ecosystemCandidateDigest",
        "ecosystemModuleHash",
        "ecosystemModuleUrl",
        "browserShellDigest",
      ],
      additionalProperties: false,
    },
    ReadonlyArray_32: {
      type: "array",
      items: { $ref: "#/$defs/ProjectPublicationArtifactDigest_33" },
    },
    ProjectPublicationArtifactDigest_33: {
      type: "object",
      properties: {
        storageKey: { type: "string", minLength: 1 },
        digest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
      },
      required: ["storageKey", "digest"],
      additionalProperties: false,
    },
    ProjectSourceOnlyAbsence_34: {
      type: "object",
      properties: {
        server: { type: "boolean" },
        database: { const: false },
        schema: { type: "boolean" },
        zero: { const: false },
        docker: { const: false },
      },
      required: ["server", "database", "schema", "zero", "docker"],
      additionalProperties: false,
    },
    ProjectPromotionLifecycleBinding_35: {
      type: "object",
      properties: {
        generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        manifestDigest: { type: "string", minLength: 1 },
        readinessDigest: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        manifest: { $ref: "#/$defs/ProjectRuntimeManifestV1_36" },
        readiness: { $ref: "#/$defs/ProjectReadinessReceiptV1_41" },
      },
      required: ["generation", "manifestDigest", "readinessDigest", "manifest", "readiness"],
      additionalProperties: false,
    },
    ProjectRuntimeManifestV1_36: {
      type: "object",
      properties: {
        adapter: { type: "string", minLength: 1 },
        projectRoot: { type: "string", minLength: 1 },
        lease: { $ref: "#/$defs/ProjectLeaseBindingV1_37" },
        generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        publicationRef: { type: "string", minLength: 1 },
        acceptedVersionId: { type: "string", minLength: 1 },
        acceptedHead: { $ref: "#/$defs/Object_38" },
        acceptedRevisionId: { type: "string", minLength: 1 },
        acceptedRecordId: { type: "string", minLength: 1 },
        manifestDigest: { type: "string", minLength: 1 },
        ownedResourceIds: { $ref: "#/$defs/ReadonlyArray_28" },
      },
      required: [
        "adapter",
        "projectRoot",
        "lease",
        "generation",
        "publicationRef",
        "acceptedVersionId",
        "manifestDigest",
        "ownedResourceIds",
      ],
      additionalProperties: false,
    },
    ProjectLeaseBindingV1_37: {
      type: "object",
      properties: {
        root: { type: "string", minLength: 1 },
        socketPath: { type: "string", minLength: 1 },
        dev: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        ino: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        ownershipToken: { type: "string", minLength: 1 },
      },
      required: ["root", "socketPath", "dev", "ino", "ownershipToken"],
      additionalProperties: false,
    },
    Object_38: { $ref: "#/$defs/Readonly_39" },
    Readonly_39: {
      type: "object",
      properties: {
        sessionId: { type: "string", minLength: 1 },
        walEpoch: { type: "string", minLength: 1 },
        seq: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        projectId: { type: "string", minLength: 1 },
      },
      required: ["sessionId", "walEpoch", "seq", "projectId"],
      additionalProperties: false,
    },
    ProjectReadinessReceiptV1_41: {
      type: "object",
      properties: {
        adapter: { type: "string", minLength: 1 },
        projectRoot: { type: "string", minLength: 1 },
        lease: { $ref: "#/$defs/ProjectLeaseBindingV1_37" },
        generation: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        publicationRef: { type: "string", minLength: 1 },
        acceptedVersionId: { type: "string", minLength: 1 },
        acceptedHead: { $ref: "#/$defs/Object_38" },
        acceptedRevisionId: { type: "string", minLength: 1 },
        acceptedRecordId: { type: "string", minLength: 1 },
        manifestDigest: { type: "string", minLength: 1 },
        evidence: true,
      },
      required: [
        "adapter",
        "projectRoot",
        "lease",
        "generation",
        "publicationRef",
        "acceptedVersionId",
        "manifestDigest",
        "evidence",
      ],
      additionalProperties: false,
    },
    ProjectBrowserRelease_42: {
      type: "object",
      properties: {
        publicationRef: { type: "string", pattern: "^pp1_b3:[0-9a-f]{32}$", minLength: 1 },
        versionId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        acceptedHead: { $ref: "#/$defs/FinalProjectHeadRefV2_22" },
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
        clientImageId: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
        coldModule: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/ProjectPublicationClientModule_26" }],
        },
        stylesheetGraph: { $ref: "#/$defs/ProjectPublicationStylesheetGraph_27" },
        artifactDigests: { $ref: "#/$defs/ReadonlyArray_32" },
      },
      required: [
        "publicationRef",
        "versionId",
        "acceptedHead",
        "acceptedRevisionId",
        "acceptedRecordId",
        "clientImageId",
        "coldModule",
        "stylesheetGraph",
        "artifactDigests",
      ],
      additionalProperties: false,
    },
    Readonly_7: { type: "object", properties: {}, additionalProperties: true },
    Object_44: {
      type: "object",
      properties: {
        kind: { const: "held" },
        selection: { anyOf: [{ $ref: "#/$defs/Object_11" }, { $ref: "#/$defs/Object_12" }] },
        reason: { $ref: "#/$defs/HistoricalActivationHoldReason_45" },
        detail: { type: "string" },
        diagnostics: { $ref: "#/$defs/Object_43" },
      },
      required: ["kind", "selection", "reason", "detail"],
      additionalProperties: false,
    },
    HistoricalActivationHoldReason_45: {
      enum: [
        "unavailable",
        "stale-selection",
        "incompatible",
        "activation-failed",
        "promotion-failed",
      ],
    },
    Object_43: { $ref: "#/$defs/ReadonlyArray_3" },
    ReadonlyArray_3: { type: "array", items: { $ref: "#/$defs/HistoryDiagnosticV1_4" } },
    HistoryDiagnosticV1_4: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, pattern: "^KST_[A-Z0-9_]+$" },
        fault: { $ref: "#/$defs/Object_5" },
        message: { type: "string" },
        repair: { $ref: "#/$defs/Object_6" },
      },
      required: ["code", "fault", "message", "repair"],
      additionalProperties: false,
    },
    Object_5: { enum: ["user", "system"] },
    Object_6: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 }, params: { $ref: "#/$defs/Readonly_7" } },
      required: ["id", "params"],
      additionalProperties: false,
    },
  },
} as const;

export const RESTORE_REVISION_RESULT_SCHEMA_V1 = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        revision: { const: 2 },
        outcome: { const: "refused" },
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
                required: ["id", "params"],
                additionalProperties: false,
              },
            },
            required: ["code", "fault", "message", "repair"],
            additionalProperties: false,
          },
        },
      },
      required: ["revision", "outcome", "diagnostics"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        revision: { const: 2 },
        outcome: { const: "served" },
        value: {
          anyOf: [
            { $ref: "#/$defs/Object_10" },
            {
              type: "object",
              properties: {
                outcome: { const: "confirmation-required" },
                target: {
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
                targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
                confirmation: {
                  type: "object",
                  properties: {
                    assessmentId: { type: "string", minLength: 1 },
                    reasons: { type: "array", items: { type: "string" } },
                    misfits: {
                      type: "array",
                      items: { $ref: "#/$defs/HistoryShapeMisfitV1" },
                      minItems: 1,
                    },
                    renameQuestions: {
                      type: "array",
                      items: { $ref: "#/$defs/HistoryShapeRenameQuestionV1" },
                      minItems: 1,
                    },
                    renames: {
                      type: "object",
                      additionalProperties: { $ref: "#/$defs/HistoryShapeRenameAnswerV1" },
                    },
                  },
                  required: ["assessmentId", "reasons"],
                  additionalProperties: false,
                },
                rejectedConfirmation: { const: true },
              },
              required: ["outcome", "target", "targetSequence", "confirmation"],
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
    HistoryShapeRenameAnswerV1: {
      anyOf: [
        {
          type: "object",
          properties: { action: { const: "rename" }, to: { type: "string", minLength: 1 } },
          required: ["action", "to"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "unrelated" } },
          required: ["action"],
          additionalProperties: false,
        },
      ],
    },
    HistoryShapeRenameQuestionV1: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        kind: { enum: ["entity", "field"] },
        entity: { type: "string", minLength: 1 },
        from: { type: "string", minLength: 1 },
        options: {
          type: "array",
          items: { $ref: "#/$defs/HistoryShapeRenameAnswerV1" },
          minItems: 1,
        },
      },
      required: ["id", "kind", "from", "options"],
      additionalProperties: false,
    },
    HistoryShapeMisfitV1: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        kind: { enum: ["enum", "not-null", "unique", "retained-collision", "removed-data"] },
        entity: { type: "string", minLength: 1 },
        field: { type: "string" },
        value: { type: "string" },
        retainedType: { type: "string", minLength: 1 },
        declaredType: { type: "string", minLength: 1 },
        rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        options: { type: "array", items: { $ref: "#/$defs/HistoryShapeMisfitAssessedOptionV1" } },
        blockedBy: {
          type: "array",
          items: {
            type: "object",
            properties: {
              entity: { type: "string", minLength: 1 },
              field: { type: "string", minLength: 1 },
              rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
            },
            required: ["entity", "field", "rows"],
            additionalProperties: false,
          },
        },
        duplicating: { type: "array", items: { $ref: "#/$defs/HistoryShapeMisfitOptionV1" } },
        emptying: { type: "integer", minimum: 1, maximum: 9007199254740991 },
      },
      required: ["id", "kind", "entity", "field", "rows", "options"],
      additionalProperties: false,
    },
    HistoryShapeMisfitAssessedOptionV1: {
      anyOf: [
        {
          type: "object",
          properties: {
            action: { const: "map-value" },
            to: { type: "string" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "to", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "set-value" },
            value: { type: "string" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "value", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "set-value" },
            input: { enum: ["string", "number", "boolean", "date", "json"] },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "input", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "set-value" },
            input: { const: "values" },
            values: { type: "array", minItems: 1, items: { type: "string" } },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "input", "values", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "remove-value" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "delete-rows" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "keep-one" },
            keep: { const: "lowest-id" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "keep", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "delete-retained-column" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "rows"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "delete-removed" },
            rows: { type: "integer", minimum: 0, maximum: 9007199254740991 },
          },
          required: ["action", "rows"],
          additionalProperties: false,
        },
      ],
    },
    HistoryShapeMisfitOptionV1: {
      anyOf: [
        {
          type: "object",
          properties: { action: { const: "map-value" }, to: { type: "string" } },
          required: ["action", "to"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "set-value" }, value: { type: "string" } },
          required: ["action", "value"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "set-value" },
            input: { enum: ["string", "number", "boolean", "date", "json"] },
          },
          required: ["action", "input"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            action: { const: "set-value" },
            input: { const: "values" },
            values: { type: "array", minItems: 1, items: { type: "string" } },
          },
          required: ["action", "input", "values"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "remove-value" } },
          required: ["action"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "delete-rows" } },
          required: ["action"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "keep-one" }, keep: { const: "lowest-id" } },
          required: ["action", "keep"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "delete-retained-column" } },
          required: ["action"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { action: { const: "delete-removed" } },
          required: ["action"],
          additionalProperties: false,
        },
      ],
    },
    Object_10: {
      type: "object",
      properties: {
        outcome: { $ref: "#/$defs/Object_11" },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_12" },
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        accepted: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_12" },
        acceptedSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        delivery: { $ref: "#/$defs/RestoreDeliveryObservationV1_13" },
        revisionAnnotation: { $ref: "#/$defs/Object_20" },
        warnings: {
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
                  params: { type: "object", additionalProperties: true },
                },
                required: ["id", "params"],
                additionalProperties: false,
              },
            },
            required: ["code", "fault", "message", "repair"],
            additionalProperties: false,
          },
        },
      },
      required: ["outcome", "target", "targetSequence", "accepted", "acceptedSequence", "delivery"],
      additionalProperties: false,
    },
    Object_11: { enum: ["accepted", "unchanged"] },
    AcceptedProjectRevisionSelectorV2_12: {
      type: "object",
      properties: {
        acceptedRevisionId: { type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$", minLength: 1 },
        acceptedRecordId: { type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$", minLength: 1 },
      },
      required: ["acceptedRevisionId", "acceptedRecordId"],
      additionalProperties: false,
    },
    RestoreDeliveryObservationV1_13: {
      type: "object",
      properties: {
        sourceSynchronization: { $ref: "#/$defs/Object_14" },
        application: { $ref: "#/$defs/Object_16" },
        servedPromotion: { $ref: "#/$defs/Object_18" },
      },
      required: ["sourceSynchronization", "application", "servedPromotion"],
      additionalProperties: false,
    },
    Object_14: {
      type: "object",
      properties: { kind: { $ref: "#/$defs/Object_15" } },
      required: ["kind"],
      additionalProperties: false,
    },
    Object_15: { enum: ["held", "pending", "synchronized", "not-applicable", "unknown"] },
    Object_16: {
      type: "object",
      properties: { kind: { $ref: "#/$defs/Object_17" } },
      required: ["kind"],
      additionalProperties: false,
    },
    Object_17: { enum: ["held", "active", "inactive", "unavailable", "none", "unknown"] },
    Object_18: {
      type: "object",
      properties: { kind: { $ref: "#/$defs/Object_19" } },
      required: ["kind"],
      additionalProperties: false,
    },
    Object_19: { enum: ["held", "pending", "unavailable", "none", "served", "unknown"] },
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
        accepted: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_12" },
        version: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        restoreProvenance: {
          anyOf: [{ type: "null" }, { $ref: "#/$defs/Object_23" }, { $ref: "#/$defs/Object_25" }],
        },
        title: { type: "string", minLength: 1, maxLength: 1024 },
        description: { anyOf: [{ type: "null" }, { type: "string" }] },
        milestoneId: { anyOf: [{ type: "null" }, { type: "string", minLength: 1 }] },
        titleSource: { $ref: "#/$defs/Object_27" },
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
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_12" },
        targetTitle: { type: "string", minLength: 1 },
      },
      required: ["targetSequence", "kind", "target"],
      additionalProperties: false,
    },
    Object_25: {
      type: "object",
      properties: {
        targetSequence: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        operationId: { type: "string", minLength: 1 },
        kind: { const: "milestone" },
        milestoneId: { type: "string", minLength: 1 },
        milestoneTitle: { type: "string", minLength: 1 },
        target: { $ref: "#/$defs/AcceptedProjectRevisionSelectorV2_12" },
      },
      required: ["targetSequence", "kind", "milestoneId", "milestoneTitle", "target"],
      additionalProperties: false,
    },
    Object_27: { enum: ["supplied", "generated"] },
  },
} as const;
