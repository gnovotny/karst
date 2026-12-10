/**
 * What a switch decides for each live binding (`queryBindingCarryDecision`): it carries one only
 * when the successor answers it the same, and names why it fences any other; a release's carry moves
 * the binding to the session incarnation it advances to. A save carries only an answer read under
 * the successor's interpreted server record; a preview's apply and end compare no records. Host
 * switches are exercised in `host-preview-requests.test.ts`; these cases cover each rule alone.
 */
import { projectShape } from "@karst/db/shape";
import type { EntityStatement } from "@karst/nf-core";
import { queryVersionId } from "@karst/server-operation/query";
import { describe, expect, it } from "vitest";

import {
  queryBindingCarryDecision,
  type QueryBindingImageFacts,
} from "../src/query-binding-carry.js";
import {
  createQueryRefreshBindingRegistry,
  type QueryReadDependency,
} from "../src/query-refresh-binding.js";
import { mintQueryScope, queryScopeForSession } from "../src/query-scope.js";
import { recoveryIdentity } from "./query-refresh-recovery-support.js";

const S = { type: { kind: "string" } } as const;
const entity = (name: string, fields: Record<string, unknown>): EntityStatement =>
  ({ stmt: "entity", name, fields }) as EntityStatement;
const TODO = entity("Todo", { title: S });
const NOTE = entity("Note", { body: S });
const VERSION = queryVersionId("tasks.v1");
/** `recoveryIdentity`'s session. */
const SESSION = { sessionId: "session-one", incarnation: 1 };

const facts = (
  entities: readonly EntityStatement[],
  overrides: Partial<QueryBindingImageFacts> = {},
): QueryBindingImageFacts => ({
  session: SESSION,
  instance: "instance-1/interpreter-1/sei-a#0",
  programId: "program-one",
  activationId: "activation-one",
  serverRecord: "record-1",
  queries: new Map([[VERSION, "reference-1"]]),
  projection: projectShape(entities),
  journalTable: () => undefined,
  presented: new Set(),
  ...overrides,
});

const TABLES = (...tables: string[]): QueryReadDependency => ({
  kind: "tables",
  tables: new Set(tables),
});
const UNKNOWN: QueryReadDependency = { kind: "unknown" };

/**
 * A binding of `VERSION` over `dependency`, minted under the session and activation above by an
 * image that runs `readUnder` (undefined: none).
 */
const record = (dependency: QueryReadDependency, readUnder: string | undefined) => {
  const registry = createQueryRefreshBindingRegistry(readUnder);
  const minted = registry.mint(
    recoveryIdentity(),
    { streamId: "stream", position: "1" },
    dependency,
  );
  return registry.lookup(minted.handle)!;
};

/**
 * A save's decision (`preview`: a preview's apply or end) for a binding read under `readUnder`,
 * `record-1` unless named (undefined: none).
 */
const decide = (
  from: QueryBindingImageFacts,
  to: QueryBindingImageFacts,
  dependency: QueryReadDependency = TABLES("todo"),
  options: { readonly preview?: boolean; readonly readUnder?: string | undefined } = {},
) =>
  queryBindingCarryDecision(
    from,
    to,
    options.preview ?? false,
  )(record(dependency, "readUnder" in options ? options.readUnder : "record-1"));

describe("a switch carries a binding", () => {
  it("when the successor serves its query on the same instance, session and declarations", () => {
    expect(decide(facts([TODO]), facts([TODO]))).toBeUndefined();
  });

  it("when only a collection it does not read is added", () => {
    expect(decide(facts([TODO]), facts([TODO, NOTE]))).toBeUndefined();
  });

  it("with an unknown dependency only when every declaration and journal table is the same", () => {
    expect(decide(facts([TODO]), facts([TODO]), UNKNOWN)).toBeUndefined();
    expect(decide(facts([TODO]), facts([TODO, NOTE]), UNKNOWN)).toBe("unknown");
  });

  // The same record runs the same interpreted server code; no record on either side runs none.
  it.each([
    ["the interpreted server record its answer was read under", "record-1"],
    ["no interpreted server record, as its answer was read under none", undefined],
  ])("at a save to an image that runs %s", (_case, serverRecord) => {
    expect(
      decide(facts([TODO], { serverRecord }), facts([TODO], { serverRecord }), TABLES("todo"), {
        readUnder: serverRecord,
      }),
    ).toBeUndefined();
  });

  // The accepted preview limit: code the query version does not cover may have changed its answer.
  it("at a preview's apply or end, under any interpreted server records", () => {
    for (const [before, read, after] of [
      ["record-1", "record-1", "record-2"],
      ["record-2", "record-1", "record-1"],
      ["record-1", "record-1", undefined],
    ] as const)
      expect(
        decide(
          facts([TODO], { serverRecord: before }),
          facts([TODO], { serverRecord: after }),
          TABLES("todo"),
          { preview: true, readUnder: read },
        ),
      ).toBeUndefined();
  });

  it("across a release's advance of the session, from the incarnation requests presented until it", () => {
    expect(decide(facts([TODO]), facts([TODO], { session: { ...SESSION, incarnation: 2 } }))).toBe(
      undefined,
    );
  });
});

describe("a carried binding's session", () => {
  it("moves to the advanced incarnation with the scope a mint under it gives, keeping its handle, head and dependency", () => {
    const registry = createQueryRefreshBindingRegistry("record-1");
    const identity = recoveryIdentity();
    const minted = registry.mint(identity, { streamId: "stream", position: "4" }, TABLES("todo"));
    const before = registry.lookup(minted.handle)!;
    const advanced = { sessionId: SESSION.sessionId, incarnation: 2 };
    const scope = queryScopeForSession(identity.query.scope, advanced)!;
    // Cold: the scope a request under the advanced incarnation mints.
    const cold = mintQueryScope(
      Object.freeze({ tenantId: "tenant-query-refresh-recovery", me: null, requestId: "req:cold" }),
      Object.freeze({
        programId: "program-query-refresh-recovery",
        activationId: identity.activationId,
      }),
      advanced,
    );
    expect(cold.ok && cold.scope).toBe(scope);
    expect(scope).not.toBe(identity.query.scope);

    // The image it moves to runs another record: the answer is still the one read under the first.
    const target = createQueryRefreshBindingRegistry("record-2");
    target.adopt(before, "image-two" as never, { session: advanced, scope });
    const after = target.lookup(minted.handle)!;
    expect(after.identity).toEqual({
      ...before.identity,
      sessionIncarnation: 2,
      releaseImageId: "image-two",
      query: { ...before.identity.query, scope },
    });
    // Scopes are opaque empty objects, which `toEqual` cannot tell apart.
    expect(after.identity.query.scope).toBe(scope);
    expect([after.head, after.scanned, after.dependency, after.readUnderRecord]).toEqual([
      before.head,
      before.scanned,
      before.dependency,
      "record-1",
    ]);
  });

  it("has no scope under another session id, or for a scope the host did not mint", () => {
    const { query } = recoveryIdentity();
    expect(queryScopeForSession(query.scope, { sessionId: "other", incarnation: 2 })).toBe(
      undefined,
    );
    expect(queryScopeForSession(Object.freeze({}) as never, SESSION)).toBe(undefined);
  });
});

describe("a switch fences a binding", () => {
  it("a shape fact already scanned", () => {
    const fenced = { ...record(TABLES("todo"), "record-1"), fenced: true as const };
    expect(queryBindingCarryDecision(facts([TODO]), facts([TODO]), false)(fenced)).toBe("shape");
  });

  it("a session other than the one requests presented to the image it leaves, or another session id", () => {
    const earlier = { ...SESSION, incarnation: 0 };
    expect(decide(facts([TODO], { session: earlier }), facts([TODO], { session: earlier }))).toBe(
      "session",
    );
    expect(
      decide(
        facts([TODO]),
        facts([TODO], { session: { sessionId: "session-two", incarnation: 2 } }),
      ),
    ).toBe("session");
    expect(decide(facts([TODO]), facts([TODO], { session: undefined }))).toBe("session");
    expect(decide(facts([TODO], { session: undefined }), facts([TODO]))).toBe("session");
  });

  // Code a query version does not cover can change its answer through state an in-place update
  // keeps, so a save carries no answer read under another record.
  it.each([
    ["another record", "record-1", "record-2"],
    ["a record, read under none", undefined, "record-1"],
    ["no record, read under one", "record-1", undefined],
  ])("at a save to an image that runs %s", (_case, read, after) => {
    expect(
      decide(
        facts([TODO], { serverRecord: read }),
        facts([TODO], { serverRecord: after }),
        TABLES("todo"),
        {
          readUnder: read,
        },
      ),
    ).toBe("server-code");
  });

  // A commit: the preview's key and the release run the same record, and a binding carried into the
  // preview from the saved image holds an answer read under the saved one.
  it("at a save from an image that runs the successor's record, an answer read under another", () => {
    const preview = { serverRecord: "record-2" };
    expect(decide(facts([TODO], preview), facts([TODO], preview))).toBe("server-code");
    expect(
      decide(facts([TODO], preview), facts([TODO], preview), TABLES("todo"), {
        readUnder: "record-2",
      }),
    ).toBeUndefined();
  });

  // `server-code` is checked last: a query body edit changes its version and reports `query`, a
  // changed table its own reason.
  it("at a save under another record, a query version the successor does not serve as `query`, a changed table as `entity`, an unknown dependency as `unknown`", () => {
    const other = { serverRecord: "record-2" };
    expect(decide(facts([TODO]), facts([TODO], { queries: new Map(), ...other }))).toBe("query");
    expect(decide(facts([TODO, NOTE]), facts([NOTE], other))).toBe("entity");
    expect(decide(facts([TODO]), facts([TODO, NOTE], other), UNKNOWN)).toBe("unknown");
    expect(decide(facts([TODO]), facts([TODO], other), UNKNOWN)).toBe("server-code");
  });

  // A `created` instance, a new Worker generation, and a change to the server packages (which
  // changes the execution image, so the executor starts another generation) all answer on
  // another instance. A re-import (`updated`, the same instance) answers another execution image,
  // or, back to an earlier one, another re-import revision; a schema revision another image.
  it.each([
    ["another Worker generation", { instance: "instance-2/interpreter-1/sei-a#0" }],
    ["another interpreter instance", { instance: "instance-1/interpreter-2/sei-a#0" }],
    ["a re-import on the same instance", { instance: "instance-1/interpreter-1/sei-b#3" }],
    ["a re-import back to the same image", { instance: "instance-1/interpreter-1/sei-a#5" }],
    ["no execution", { instance: undefined }],
  ])("%s", (_case, overrides) => {
    expect(decide(facts([TODO]), facts([TODO], overrides))).toBe("execution");
    expect(decide(facts([TODO], overrides), facts([TODO], overrides))).toBe(
      overrides.instance === undefined ? "execution" : undefined,
    );
  });

  // The version hashes the body, every declaration it reaches, the contracts and the activation.
  it.each([
    ["its query version is not served", { queries: new Map() }],
    [
      "its version is served for another reference",
      { queries: new Map([[VERSION, "reference-2"]]) },
    ],
    ["another activation", { activationId: "activation-two" }],
    ["another program", { programId: "program-two" }],
  ])("%s", (_case, overrides) => {
    expect(decide(facts([TODO]), facts([TODO], overrides))).toBe("query");
  });

  it.each([
    ["a field rename", entity("Todo", { name: S })],
    ["an access rule alone", { ...TODO, access: { read: "authenticated" } } as EntityStatement],
    ["a title alone", { ...TODO, title: "title" } as EntityStatement],
  ])("%s on a table it read, which its code does not reach", (_case, changed) => {
    expect(decide(facts([TODO, NOTE]), facts([changed, NOTE]))).toBe("entity");
    expect(decide(facts([TODO, NOTE]), facts([changed, NOTE]), TABLES("note"))).toBeUndefined();
  });

  it("a table it read that the successor declares under no entity", () => {
    expect(decide(facts([TODO, NOTE]), facts([NOTE]))).toBe("entity");
  });

  it("a renamed entity, whose journal table is still the saved one", () => {
    const renamed = facts([entity("Task", { title: S })], {
      journalTable: (name) => (name === "Task" ? "todo" : undefined),
    });
    expect(decide(facts([TODO]), renamed)).toBe("entity");
  });

  it("a preview's view presenting a table it read, on either side; with an unknown dependency, any view", () => {
    const viewed = (entities: readonly EntityStatement[]) =>
      facts(entities, { presented: new Set(["todo"]) });
    expect(decide(facts([TODO, NOTE]), viewed([TODO, NOTE]))).toBe("view");
    expect(decide(viewed([TODO, NOTE]), facts([TODO, NOTE]))).toBe("view");
    expect(decide(viewed([TODO, NOTE]), facts([TODO, NOTE]), TABLES("note"))).toBeUndefined();
    expect(decide(viewed([TODO, NOTE]), facts([TODO, NOTE]), UNKNOWN)).toBe("view");
  });
});
