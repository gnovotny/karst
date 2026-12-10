/**
 * Ordinary frozen capability envelope. Uncovered properties are absent;
 * CALL of an undeclared path throws KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS. Native compiled Drizzle is the
 * named `db.query` capability port.
 */
import {
  OPEN_AUTHORITY_CAPABILITY_IMPORTS,
  openAuthoritySignature,
  type EffectEdge,
  type EffectKind,
  type Signature,
} from "@karst/nf-effects";
import type { EntityStatement } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { assertCapabilityEnvelopePath, assertCapabilityImportPath, narrowCtx } from "../src/narrow";
import { authorizeModuleDatabaseQuery, type ModuleDatabaseQuery } from "../src/module-database";
import { buildServerCtx, type ServerCtxDeps } from "../src/server-ctx";
import { WriteSet } from "../src/write-set";
import { makeNowPin } from "../src/serve-helpers.js";
import type { RequestCtx } from "../src/pipeline";

function makeCtx(): Record<string, unknown> {
  return {
    me: { id: "u1", role: "admin" },
    env: { API_URL: "http://api", SECRET: "shh" },
    email: { send: () => true, sms: () => true },
  };
}

function sig(...effects: EffectEdge[]): Signature {
  return { name: "handler", effects };
}
const e = (kind: EffectKind, subject: string): EffectEdge => ({ kind, subject, tier: "exact" });

function denialOf(fn: () => unknown): { code?: unknown; fault?: unknown; repair?: unknown } {
  try {
    fn();
  } catch (err) {
    return err as { code?: unknown; fault?: unknown; repair?: unknown };
  }
  throw new Error(
    "expected a KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS denial, but the access was permitted",
  );
}

describe("native db.query envelope", () => {
  test("native db.query is permitted at the envelope; authorizeModuleDatabaseQuery is the reach gate", () => {
    const writesTask = sig(e("writes", "Task"));
    expect(() => assertCapabilityEnvelopePath(["db", "query"], writesTask)).not.toThrow();
  });
});

describe("whole-ctx membrane", () => {
  test("a writes-entity envelope cannot reach ctx.email (capability confinement)", () => {
    const writesTask = sig(e("writes", "Task"));
    const ctx = narrowCtx(makeCtx(), writesTask);
    expect((ctx as Record<string, unknown>).email).toBeUndefined();
    expect((ctx as Record<string, unknown>).me).toBeUndefined();
    expect(denialOf(() => assertCapabilityEnvelopePath(["email", "send"], writesTask)).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
    expect(denialOf(() => assertCapabilityEnvelopePath(["me", "role"], writesTask)).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
  });

  test("`calls email.send` reaches ctx.email.send but not ctx.email.sms", () => {
    const emailSend = sig(e("calls", "email.send"));
    const ctx = narrowCtx(makeCtx(), emailSend);
    expect(() =>
      ((ctx as Record<string, unknown>).email as { send: (v: unknown) => unknown }).send({}),
    ).not.toThrow();
    expect(((ctx as Record<string, unknown>).email as Record<string, unknown>).sms).toBeUndefined();
    expect(denialOf(() => assertCapabilityEnvelopePath(["email", "sms"], emailSend)).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
  });

  test("data-path edges: `reads ctx.me.role` reaches me.role only; `reads env.API_URL` reaches that key only", () => {
    const paths = sig(e("reads", "ctx.me.role"), e("reads", "env.API_URL"));
    const ctx = narrowCtx(makeCtx(), paths);
    expect((ctx as Record<string, { role: string }>).me.role).toBe("admin");
    expect((ctx as Record<string, { API_URL: string }>).env.API_URL).toBe("http://api");
    expect((ctx as Record<string, Record<string, unknown>>).me.id).toBeUndefined();
    expect((ctx as Record<string, Record<string, unknown>>).env.SECRET).toBeUndefined();
    expect(denialOf(() => assertCapabilityEnvelopePath(["me", "id"], paths)).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
    expect(denialOf(() => assertCapabilityEnvelopePath(["env", "SECRET"], paths)).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
  });

  test("bare whole-subtree read: `reads ctx.me` grants ctx.me.id (no false KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS)", () => {
    const ctx = narrowCtx(makeCtx(), sig(e("reads", "ctx.me")));
    expect((ctx as Record<string, { id: string; role: string }>).me.id).toBe("u1");
    expect((ctx as Record<string, { id: string; role: string }>).me.role).toBe("admin");
  });
});

describe("the open authority (effects analysis off)", () => {
  test("reaches every ctx path, and its roster covers every capability root", () => {
    const open = openAuthoritySignature("handler");
    const ctx = narrowCtx(makeCtx(), open) as Record<string, Record<string, unknown>>;
    expect(ctx.me!.id).toBe("u1");
    expect(ctx.env!.SECRET).toBe("shh");
    expect(() => (ctx.email!.sms as () => unknown)()).not.toThrow();
    for (const path of [
      ["db", "query"],
      ["email", "send"],
      ["me", "role"],
    ]) {
      expect(() => assertCapabilityEnvelopePath(path, open)).not.toThrow();
    }
    for (const path of [["db"], ["me"], ["storage", "grantUpload"], ["auth", "asSystem"]]) {
      expect(() =>
        assertCapabilityImportPath(path, OPEN_AUTHORITY_CAPABILITY_IMPORTS),
      ).not.toThrow();
    }
  });

  test("passes the database packet gate for every table and the wildcard", () => {
    const reach = { reads: ["public.tasks", "notes", "db.*"], writes: ["public.tasks", "db.*"] };
    const query = { reach } as unknown as ModuleDatabaseQuery;
    const tables = { "public.tasks": "Task", "public.notes": "Note" };
    expect(() =>
      authorizeModuleDatabaseQuery(query, openAuthoritySignature("handler"), tables),
    ).not.toThrow();
    expect(() => authorizeModuleDatabaseQuery(query, sig(e("reads", "Task")), tables)).toThrow();
  });
});

describe("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS diagnostic shape", () => {
  test("carries code, fault, message and typed sync-declaration repair metadata", () => {
    const writesTask = sig(e("writes", "Task"));
    const d = denialOf(() => assertCapabilityEnvelopePath(["email", "send"], writesTask)) as {
      code: string;
      fault: string;
      message: string;
      repair: { id: string; params: { add: string[]; remove: string[] } };
    };
    expect(d.code).toBe("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS");
    expect(d.fault).toBe("user");
    expect(typeof d.message).toBe("string");
    expect(d.repair.id).toBe("sync-declaration");
    expect(d.repair.params.remove).toEqual([]);
  });
});

describe("ordinary call-time envelope (no per-invocation GET membrane)", () => {
  test("empty import roster exposes no capability roots even when the raw root and envelope contain them", () => {
    const ctx = narrowCtx(makeCtx(), sig(e("writes", "Task")), {
      capabilityImports: [],
    }) as Record<string, unknown>;
    expect(Object.keys(ctx)).toEqual([]);
    expect(ctx.me).toBeUndefined();
    expect(ctx.email).toBeUndefined();
  });

  test("assertCapabilityImportPath refuses an undeclared root and permits an imported prefix", () => {
    expect(denialOf(() => assertCapabilityImportPath(["db", "query"], [])).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
    expect(denialOf(() => assertCapabilityImportPath(["me"], [])).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
    expect(denialOf(() => assertCapabilityImportPath(["storage", "metadata"], [])).code).toBe(
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
    expect(() =>
      assertCapabilityImportPath(["db", "query"], [{ local: "DB", path: ["db"] }]),
    ).not.toThrow();
    expect(() =>
      assertCapabilityImportPath(["me"], [{ local: "currentUser", path: ["me"] }]),
    ).not.toThrow();
  });
});
// oxlint-disable-next-line eslint/no-unused-vars -- the namespace scopes these cases; its body registers the tests
namespace ServerCtxCases {
  const projectEntity: EntityStatement = {
    stmt: "entity",
    name: "Project",
    fields: {
      title: { type: { kind: "string" } },
      status: { type: { kind: "enum", values: ["open", "done"] }, default: "open" },
    },
  };
  const taskEntity: EntityStatement = {
    stmt: "entity",
    name: "Task",
    fields: { title: { type: { kind: "string" } } },
  };
  const entities: ReadonlyMap<string, EntityStatement> = new Map([
    ["Project", projectEntity],
    ["Task", taskEntity],
  ]);
  const rc: RequestCtx = {
    tenantId: "t1",
    me: "u1" as unknown as RequestCtx["me"],
    requestId: "req-1",
  };
  const MUT = "mutation-abc";
  const e = (kind: EffectKind, subject: string): EffectEdge => ({ kind, subject, tier: "exact" });
  const sig = (...effects: EffectEdge[]): Signature => ({ name: "h", effects });
  function makeDeps(over: Partial<ServerCtxDeps> = {}): ServerCtxDeps {
    return {
      entities,
      fetchRow: async () => null,
      pinNow: () => 1000,
      mutationId: MUT,
      ...over,
    };
  }
  type Ctx = {
    me: string | null;
    now: () => number;
  };
  describe("(d) now() is request-memoized and shared with the request NowPin", () => {
    test("two now() calls + one direct pin read sample ONE clock read", () => {
      let calls = 0;
      const pin = makeNowPin(() => {
        calls += 1;
        return 1234;
      });
      const ws = new WriteSet(entities);
      const ctx = buildServerCtx(rc, sig(), ws, makeDeps({ pinNow: pin.pinNow })) as Ctx;
      expect(ctx.now()).toBe(1234);
      expect(ctx.now()).toBe(1234);
      expect(pin.pinNow()).toBe(1234);
      expect(calls).toBe(1);
      expect(pin.sampled()).toBe(1234);
    });
  });
  describe("(e) the ctx surface is minimal and null-proto (nothing else in scope)", () => {
    test("keys are exactly [me, now]; prototype is null; no substrate handles", () => {
      const ws = new WriteSet(entities);
      const ctx = buildServerCtx(rc, sig(e("reads", "Task")), ws, makeDeps());
      expect(Object.keys(ctx as object)).toEqual(["me", "now"]);
      expect(Object.getPrototypeOf(ctx)).toBe(null);
      const c = ctx as Ctx & Record<string, unknown>;
      expect(c.me).toBe("u1");
      expect(c.pg).toBeUndefined();
      expect(c.tx).toBeUndefined();
      expect(c.tenantId).toBeUndefined();
      expect(c.requestId).toBeUndefined();
    });
  });
  test("a route that writes and calls out still gets EXACTLY {me, now}", () => {
    const ws = new WriteSet(entities);
    const ctx = buildServerCtx(
      rc,
      sig(e("writes", "Task"), e("calls", "email.send")),
      ws,
      makeDeps(),
    );
    expect(Object.keys(ctx as object)).toEqual(["me", "now"]);
  });
}
