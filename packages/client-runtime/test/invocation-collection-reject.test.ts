import { describe, expect, it } from "vitest";
import {
  MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT,
} from "@karst/server-operation";
import { createAdmittedServerOperationRuntime } from "../src/image/admitted-server-operation";
import {
  boundedCauseMessage,
  ClientExecutionError,
  containedFaultCause,
} from "../src/execution-error";
import { createHttpInvocationTransport } from "../src/invocation-transport";
import { callableIdentities } from "./image/server-identities-fixture";

const diagnostic = {
  code: "KST_COLLECTION_OPERATION_INVALID",
  fault: "user",
  message: "KST_COLLECTION_OPERATION_INVALID: invalid-value",
  repair: {
    id: "correct-collection-operation",
    params: {
      reason: "invalid-value",
      operation: "update",
      collection: "task",
      path: "options.data.done",
    },
  },
};

async function settlement(payload: unknown) {
  const client = createHttpInvocationTransport({
    fetch: async () =>
      new Response(JSON.stringify(payload), {
        status: 400,
        headers: {
          "x-server-function-format": "8",
          "x-server-function-error": "true",
          "x-karst-invocation-id": "inv:collection-reject",
        },
      }),
  });
  const accepted = await client.acceptServerReference!({
    serverReferenceId: "ref:collection-reject",
    args: [],
    signal: new AbortController().signal,
  });
  expect(accepted).toMatchObject({ ok: true, invocationId: "inv:collection-reject" });
  if (!accepted.ok) throw new Error("expected retained acceptance identity");
  return accepted.settlement;
}

describe("accepted collection rejection transport", () => {
  it("preserves the failed user diagnostic and its already accepted invocation", async () => {
    expect(await settlement({ ok: false, ...diagnostic })).toEqual({
      status: "failed",
      invocationId: "inv:collection-reject",
      fault: diagnostic,
    });
  });

  it("preserves bounded authored throws and rejects malformed projections", async () => {
    const fault = {
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      message: "Insufficient stock; order unchanged.",
      thrown: "Insufficient stock; order unchanged.",
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    };
    expect(await settlement({ ok: false, ...fault })).toEqual({
      status: "failed",
      invocationId: "inv:collection-reject",
      fault,
    });
    for (const invalid of [
      { ...fault, fault: "system" },
      { ...fault, message: "different" },
      { ...fault, thrown: "x".repeat(4097), message: "x".repeat(4097) },
      { ...fault, repair: { id: "arbitrary", params: { add: [], remove: [] } } },
      { ...fault, repair: { ...fault.repair, params: { add: ["unexpected"], remove: [] } } },
      { ...fault, rawException: "private" },
    ]) {
      expect(await settlement({ ok: false, ...invalid })).toMatchObject({
        status: "failed",
        fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
      });
    }
  });

  it.each(["browser-pglite", "browser-sqlite"])(
    "keeps a %s KST_BROWSER_STORAGE_QUOTA_EXCEEDED on either side of acceptance",
    async (component) => {
      const fault = {
        code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
        fault: "user",
        message: `KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (${component}): storage is full`,
        repair: { id: "free-browser-storage", params: { component } },
      };
      expect(await settlement({ ok: false, ...fault })).toEqual({
        status: "failed",
        invocationId: "inv:collection-reject",
        fault,
      });
      for (const invalid of [
        { ...fault, message: "different" },
        { ...fault, repair: { ...fault.repair, params: { component: "storage-folder" } } },
      ]) {
        expect(await settlement({ ok: false, ...invalid })).toMatchObject({
          status: "failed",
          fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
        });
      }
      const refused = await createHttpInvocationTransport({
        fetch: async () =>
          new Response(JSON.stringify({ ok: false, ...fault }), {
            status: 400,
            headers: {
              "x-server-function-format": "8",
              "x-server-function-error": "true",
            },
          }),
      }).acceptServerReference!({
        serverReferenceId: "ref:collection-reject",
        args: [],
        signal: new AbortController().signal,
      });
      expect(refused).toEqual({ ok: false, ...fault });
    },
  );

  it("keeps a server preview's refusal with its fixed message, which says to retry", async () => {
    for (const fault of [
      {
        code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        fault: "user",
        message: MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
        repair: {
          id: "retry-after",
          params: { reason: "preview-in-progress", use: "transaction" },
        },
      },
      // An environment change applying in place refuses program entry points alone.
      {
        code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        fault: "user",
        message: MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS,
        repair: { id: "retry-after", params: { reason: "environment-apply", use: "program" } },
      },
      {
        code: "KST_PREVIEW_BLOCKS_UPLOAD_GRANT",
        fault: "user",
        message: MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT,
        repair: { id: "retry-after", params: { reason: "preview-in-progress" } },
      },
    ]) {
      expect(await settlement({ ok: false, ...fault })).toEqual({
        status: "failed",
        invocationId: "inv:collection-reject",
        fault,
      });
      for (const invalid of [
        { ...fault, message: "different" },
        { ...fault, repair: { id: "retry-after", params: { reason: "other" } } },
      ]) {
        expect(await settlement({ ok: false, ...invalid })).toMatchObject({
          status: "failed",
          fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
        });
      }
    }
  });

  it("retains the existing closed database and query-snapshot diagnostics", async () => {
    for (const fault of [
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        fault: "user",
        message: "KST_UNIQUE_FIELD_CONFLICT",
        repair: {
          id: "deduplicate-values-and-retry",
          params: { entity: "task", field: "title" },
        },
      },
      {
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        fault: "user",
        message: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        repair: {
          id: "resolve-reference-constraint",
          params: {
            reason: "missing-target",
            sourceEntity: "task",
            field: "project",
            targetEntity: "project",
            targetId: "00000000-0000-4000-8000-000000000001",
          },
        },
      },
      {
        code: "KST_REQUIRED_FIELD_MISSING",
        fault: "user",
        message: 'KST_REQUIRED_FIELD_MISSING: required field "title" missing',
        repair: {
          id: "correct-write-value",
          params: { entity: "task", field: "title", detail: 'required field "title" missing' },
        },
      },
      {
        code: "KST_WRITE_TARGET_STALE",
        fault: "user",
        message: "KST_WRITE_TARGET_STALE",
        repair: {
          id: "refresh-row-and-retry",
          params: { op: "update", entity: "task", id: "task-1" },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        message: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: { component: "physical-database", phase: "execute", reason: "vehicle-failure" },
        },
      },
      {
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        message: "KST_QUERY_HOST_AUTHORITY_FAILED",
        repair: {
          id: "report-system-fault",
          params: { reason: "query-snapshot-write" },
        },
      },
      {
        code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
        fault: "user",
        message:
          "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
        repair: {
          id: "narrow-relationship-options",
          params: { collection: "contacts", limit: 500 },
        },
      },
    ]) {
      expect(await settlement({ ok: false, ...fault })).toEqual({
        status: "failed",
        invocationId: "inv:collection-reject",
        fault,
      });
    }
  });

  it("throws the KST_RELATIONSHIP_OPTIONS_TOO_MANY narrowing refusal to a relationship loader with its fixed message", async () => {
    const narrow = {
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      message:
        "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
      repair: { id: "narrow-relationship-options", params: { collection: "contacts", limit: 500 } },
    };
    const runtime = createAdmittedServerOperationRuntime(
      createHttpInvocationTransport({
        fetch: async () =>
          new Response(JSON.stringify({ ok: false, ...narrow }), {
            status: 400,
            headers: {
              "x-server-function-format": "8",
              "x-server-function-error": "true",
              "x-karst-invocation-id": "inv:options",
            },
          }),
      }),
      { identities: callableIdentities({ "key:options": "ref:options" }) },
    );
    try {
      const loadOptions = runtime.bind({
        callableKey: "key:options",
      }) as unknown as () => Promise<unknown>;
      const error = (await loadOptions().catch((caught: unknown) => caught)) as Error;
      expect(error).toMatchObject({
        code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
        fault: "user",
        repairId: "narrow-relationship-options",
        params: { collection: "contacts", limit: "500" },
      });
      // The picker renders `error.message`; the code appears once.
      expect(error.message).toBe(narrow.message);
    } finally {
      runtime.retire();
    }
  });

  it("throws a refused write value with its shape message, which a page's action failure and app_act's log show", async () => {
    // The trial's write: an ISO date string sent to a date field.
    const mismatch = {
      code: "KST_FIELD_TYPE_MISMATCH",
      fault: "user",
      message: 'KST_FIELD_TYPE_MISMATCH: field "lastWatered" expects a valid Date',
      repair: {
        id: "correct-write-value",
        params: {
          entity: "plants",
          field: "lastWatered",
          detail: 'field "lastWatered" expects a valid Date',
        },
      },
    };
    const runtime = createAdmittedServerOperationRuntime(
      createHttpInvocationTransport({
        fetch: async () =>
          new Response(JSON.stringify({ ok: false, ...mismatch }), {
            status: 400,
            headers: {
              "x-server-function-format": "8",
              "x-server-function-error": "true",
              "x-karst-invocation-id": "inv:watered",
            },
          }),
      }),
      { identities: callableIdentities({ "key:watered": "ref:watered" }) },
    );
    try {
      const watered = runtime.bind({
        callableKey: "key:watered",
      }) as unknown as () => Promise<unknown>;
      const error = (await watered().catch((caught: unknown) => caught)) as Error;
      expect(error).toBeInstanceOf(ClientExecutionError);
      expect(error).toMatchObject({
        code: "KST_FIELD_TYPE_MISMATCH",
        repairId: "correct-write-value",
      });
      // An action failure renders `error.message`; app_act logs an unhandled one as `name: message`.
      expect(error.message).toBe(mismatch.message);
      expect(String(error)).toBe(
        'ClientExecutionError: KST_FIELD_TYPE_MISMATCH: field "lastWatered" expects a valid Date',
      );
    } finally {
      runtime.retire();
    }
  });

  it("throws an authored Error's answer with the message the app wrote and the code apart", async () => {
    // Terra physio-clinic #60: the page showed "KST_UNCAUGHT_THROW: Error: This practitioner…".
    const answer = async (thrown: string): Promise<unknown> => {
      const runtime = createAdmittedServerOperationRuntime(
        createHttpInvocationTransport({
          fetch: async () =>
            new Response(
              JSON.stringify({
                ok: false,
                code: "KST_UNCAUGHT_THROW",
                fault: "user",
                message: thrown,
                thrown,
                repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
              }),
              {
                status: 400,
                headers: {
                  "x-server-function-format": "8",
                  "x-server-function-error": "true",
                  "x-karst-invocation-id": "inv:book",
                },
              },
            ),
        }),
        { identities: callableIdentities({ "key:book": "ref:book" }) },
      );
      try {
        const book = runtime.bind({ callableKey: "key:book" }) as unknown as () => Promise<unknown>;
        return await book().catch((caught: unknown) => caught);
      } finally {
        runtime.retire();
      }
    };
    const text = "This practitioner already has an appointment at that time.";
    const error = await answer(`Error: ${text}`);
    expect(error).toBeInstanceOf(ClientExecutionError);
    expect(error).toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      message: text,
      repairId: "inspect-thrown-value",
    });
    expect(containedFaultCause(error)).toEqual({
      causeCode: "KST_UNCAUGHT_THROW",
      causeMessage: text,
    });
    // An authored subclass's name goes too; a display with no `name: ` (a strict primitive's) stays whole.
    expect(await answer("BookingError: Slot taken.")).toMatchObject({ message: "Slot taken." });
    expect(await answer("slot taken")).toMatchObject({ message: "slot taken" });
  });

  it("throws a typed answer a component boundary names as its cause, with its repair params", async () => {
    const thrown = async (answer: object): Promise<unknown> => {
      const runtime = createAdmittedServerOperationRuntime(
        createHttpInvocationTransport({
          fetch: async () =>
            new Response(JSON.stringify({ ok: false, ...answer }), {
              status: 400,
              headers: {
                "x-server-function-format": "8",
                "x-server-function-error": "true",
                "x-karst-invocation-id": "inv:typed",
              },
            }),
        }),
        { identities: callableIdentities({ "key:save": "ref:save" }) },
      );
      try {
        const save = runtime.bind({ callableKey: "key:save" }) as unknown as () => Promise<unknown>;
        return await save().catch((caught: unknown) => caught);
      } finally {
        runtime.retire();
      }
    };
    // Specifics in params.
    const missing = await thrown({
      code: "KST_REQUIRED_FIELD_MISSING",
      fault: "user",
      message: 'KST_REQUIRED_FIELD_MISSING: required field "name" missing',
      repair: {
        id: "correct-write-value",
        params: { entity: "Item", field: "name", detail: 'required field "name" missing' },
      },
    });
    expect(containedFaultCause(missing)).toEqual({
      causeCode: "KST_REQUIRED_FIELD_MISSING",
      causeMessage: 'required field "name" missing entity=Item field=name',
    });
    // The capabilities to declare stay a list, readable as JSON; an empty list is left out.
    const denied = await thrown({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
      message: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      repair: {
        id: "sync-declaration",
        params: { add: ["writes Item", "reads Order"], remove: [] },
      },
    });
    expect(denied).toMatchObject({ params: { add: ["writes Item", "reads Order"], remove: [] } });
    expect(containedFaultCause(denied)).toEqual({
      causeCode: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      causeMessage: 'add=["writes Item","reads Order"]',
    });
    // A param repeating the message is left out; the others follow, keys sorted.
    expect(containedFaultCause(await thrown({ ok: false, ...diagnostic }))).toEqual({
      causeCode: "KST_COLLECTION_OPERATION_INVALID",
      causeMessage: "invalid-value collection=task operation=update path=options.data.done",
    });
    // A message near the cause bound is cut, never its params: past the preview refusal's fixed
    // message its `reason` and `use` follow whole.
    const preview = await thrown({
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      fault: "user",
      message: MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
      repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "read" } },
    });
    const previewCause = containedFaultCause(preview)!;
    expect(previewCause.causeCode).toBe("KST_PREVIEW_BLOCKS_DATA_ACCESS");
    expect(previewCause.causeMessage!.length).toBeLessThanOrEqual(240);
    expect(previewCause.causeMessage).toMatch(/… reason=preview-in-progress use=read$/u);
    expect(boundedCauseMessage(previewCause.causeMessage!)).toBe(previewCause.causeMessage);
    // A system answer is not marked: it keeps its own report.
    const system = await thrown({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      message: "KST_DATABASE_EXECUTION_FAILED",
      repair: {
        id: "report-system-fault",
        params: { component: "physical-database", phase: "execute", reason: "vehicle-failure" },
      },
    });
    expect(system).toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });
    expect(containedFaultCause(system)).toBeUndefined();
  });

  it("names the code once whether or not the message already leads with it", () => {
    const params = { entity: "task", field: "title" };
    expect(
      new ClientExecutionError(
        "KST_UNIQUE_FIELD_CONFLICT",
        "KST_UNIQUE_FIELD_CONFLICT",
        "user",
        params,
        "deduplicate-values-and-retry",
      ).message,
    ).toBe("KST_UNIQUE_FIELD_CONFLICT");
    expect(
      new ClientExecutionError("KST_HYDRATION_FAILED", "the root did not hydrate", "system")
        .message,
    ).toBe("KST_HYDRATION_FAILED: the root did not hydrate");
  });

  it("keeps the code of a user fault the table has no row for", async () => {
    for (const [wire, repair] of [
      [{ id: "skip-empty-insert" }, { id: "skip-empty-insert", params: {} }],
      [
        { id: "keep-work-inside-transaction", params: { reason: "after-commit" } },
        { id: "keep-work-inside-transaction", params: { reason: "after-commit" } },
      ],
      [
        { id: "sync-declaration", params: { add: ["a"], remove: [] } },
        { id: "sync-declaration", params: { add: ["a"], remove: [] } },
      ],
    ]) {
      const fault = { code: "KST_EMPTY_INSERT", fault: "user", message: "KST_EMPTY_INSERT" };
      expect(await settlement({ ok: false, ...fault, repair: wire })).toEqual({
        status: "failed",
        invocationId: "inv:collection-reject",
        fault: { ...fault, repair },
      });
    }
    const unrepaired = {
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      fault: "user",
      message: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
    };
    expect(await settlement({ ok: false, ...unrepaired })).toEqual({
      status: "failed",
      invocationId: "inv:collection-reject",
      fault: unrepaired,
    });
  });

  it("keeps the system floor for a malformed answer outside the table", async () => {
    const fault = {
      code: "KST_EMPTY_INSERT",
      fault: "user",
      message: "KST_EMPTY_INSERT",
      repair: { id: "skip-empty-insert" },
    };
    for (const payload of [
      { ...fault, fault: "system" },
      { ...fault, message: "password=secret" },
      { ...fault, rawException: "secret" },
      { ...fault, thrown: "secret" },
      { ...fault, repair: "skip-empty-insert" },
      { ...fault, repair: { id: "" } },
      { ...fault, repair: { id: "skip-empty-insert", params: { reason: 1 } } },
      { ...fault, repair: { id: "skip-empty-insert", params: { list: [1] } } },
      { ...fault, repair: { id: "skip-empty-insert", extra: true } },
      { ...fault, code: "kst_not_a_code", message: "kst_not_a_code" },
      {
        ...fault,
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        message: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      },
      {
        ...fault,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        message: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      },
    ]) {
      expect(await settlement({ ok: false, ...payload })).toMatchObject({
        status: "failed",
        fault: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          repair: { params: { phase: "settle" } },
        },
      });
    }
  });

  it("does not let a table code with a bad repair fall through to the general rule", async () => {
    expect(
      await settlement({
        ok: false,
        code: "KST_FIELD_TYPE_MISMATCH",
        fault: "user",
        message: "KST_FIELD_TYPE_MISMATCH",
        repair: { id: "invented", params: {} },
      }),
    ).toMatchObject({
      status: "failed",
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
    });
  });

  it("gives the page a user error for a fault outside the table", async () => {
    const page = async (payload: unknown) => {
      const runtime = createAdmittedServerOperationRuntime(
        createHttpInvocationTransport({
          fetch: async () =>
            new Response(JSON.stringify(payload), {
              status: 400,
              headers: {
                "x-server-function-format": "8",
                "x-server-function-error": "true",
                "x-karst-invocation-id": "inv:page",
              },
            }),
        }),
        { identities: callableIdentities({ "key:page": "ref:page" }) },
      );
      try {
        const call = runtime.bind({ callableKey: "key:page" }) as unknown as () => Promise<unknown>;
        return await call().catch((caught: unknown) => caught);
      } finally {
        runtime.retire();
      }
    };
    const empty = await page({
      ok: false,
      code: "KST_EMPTY_INSERT",
      fault: "user",
      message: "KST_EMPTY_INSERT",
      repair: { id: "skip-empty-insert" },
    });
    expect(empty).toBeInstanceOf(ClientExecutionError);
    expect(empty).toMatchObject({
      code: "KST_EMPTY_INSERT",
      fault: "user",
      repairId: "skip-empty-insert",
    });
    const unrepaired = await page({
      ok: false,
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      fault: "user",
      message: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
    });
    expect(unrepaired).toMatchObject({
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      fault: "user",
    });
  });

  it("retains the protocol system floor for malformed accepted errors", async () => {
    for (const payload of [
      { ok: false, ...diagnostic, code: "KST_TEST_UNKNOWN" },
      { ok: false, ...diagnostic, fault: "system" },
      { ok: false, ...diagnostic, message: "password=secret" },
      {
        ok: false,
        ...diagnostic,
        repair: {
          ...diagnostic.repair,
          params: { ...diagnostic.repair.params, reason: "invented" },
        },
      },
      { ok: false, ...diagnostic, repair: { id: "arbitrary", params: diagnostic.repair.params } },
      { ok: false, ...diagnostic, rawException: "secret" },
    ]) {
      expect(await settlement(payload)).toMatchObject({
        status: "failed",
        invocationId: "inv:collection-reject",
        fault: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          repair: { params: { phase: "settle" } },
        },
      });
    }
  });
});
