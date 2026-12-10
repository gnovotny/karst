// @vitest-environment jsdom
import { test, expect } from "vitest";
import { query, revalidate } from "@solidjs/router";
import { createTransportQuery, encodeTransportTuple } from "@karst/server-operation";
import { installClientExecution } from "../../src/image/install";
import { nativeRouterQueryBinderFor } from "../../src/image/managed-query-read";
test.each([
  ["optional", undefined, null],
  ["dated", new Date(123), new Date(123).toISOString()],
])(
  "native %s arguments retain distinct cached identities through the admitted binder",
  async (name, firstArg, secondArg) => {
    let calls = 0;
    const client = installClientExecution(undefined, { releaseImageId: "b3:review" });
    let target: (...args: readonly unknown[]) => unknown;
    const routerKey = `review-${name}`;
    const q = createTransportQuery(query, (value?: unknown) => target(value), routerKey);
    target = nativeRouterQueryBinderFor(client, () => async (value) => ({
      calls: ++calls,
      kind: value instanceof Date ? "date" : typeof value,
    }))({
      ownerSlot: "app.tsx#query",
      querySiteId: "query-site",
      queryId: "query",
      sourceCallableKey: "key:query",
      routerKey,
      arguments: { elements: [{ kind: "canonical" }], optionalFrom: 0 },
      result: { kind: "canonical" },
    })(q);
    expect(q.keyFor(firstArg)).not.toBe(q.keyFor(secondArg));
    expect(new Headers({ "X-Revalidate": q.keyFor(firstArg) }).get("X-Revalidate")).toBe(
      q.keyFor(firstArg),
    );
    const first = await q(firstArg);
    const second = await q(secondArg);
    expect({ first, second, calls }).toEqual({
      first: { calls: 1, kind: firstArg instanceof Date ? "date" : typeof firstArg },
      second: { calls: 2, kind: typeof secondArg },
      calls: 2,
    });
    expect(await q(firstArg)).toEqual(first);
    expect(calls).toBe(2);
    revalidate(q.keyFor(firstArg));
    expect(await q(firstArg)).toMatchObject({ calls: 3 });
    expect(await q(secondArg)).toEqual(second);
  },
);

test("ordinary JSON keeps native keys and shared cache while typed values snapshot before evaluation", async () => {
  const name = "review-ordinary";
  const source = (value: unknown) => value;
  const native = query(source, name);
  const wrapped = createTransportQuery(query, source, name);
  expect(wrapped.key).toBe(native.key);
  expect(wrapped.keyFor({ b: 2, a: 1 })).toBe(native.keyFor({ a: 1, b: 2 }));
  expect(await wrapped({ a: 1 })).toBe(await native({ a: 1 }));
  const date = new Date(123);
  const dated = createTransportQuery(
    query,
    async (value: Date) => {
      await Promise.resolve();
      return value.getTime();
    },
    "review-snapshot",
  );
  const pending = dated(date);
  date.setTime(456);
  expect(await pending).toBe(123);
  expect(await dated(date)).toBe(456);
});

test("omitted slots stay distinct and invalid values cannot reuse a successful JSON cache entry", async () => {
  const arity = createTransportQuery(
    query,
    async (...args: unknown[]) => args.length,
    "review-arity",
  );
  expect(arity.keyFor()).not.toBe(arity.keyFor(undefined));
  expect(await arity()).toBe(0);
  expect(await arity(undefined)).toBe(1);
  let calls = 0;
  const guarded = createTransportQuery(
    query,
    async (...args: unknown[]) => {
      calls++;
      if (!encodeTransportTuple(args).ok) throw new Error("argument gate refused");
      return "valid";
    },
    "review-invalid",
  );
  expect(await guarded({})).toBe("valid");
  await expect(guarded({ missing: () => 1 })).rejects.toThrow("argument gate refused");
  expect(calls).toBe(2);
  expect(await guarded({})).toBe("valid");
  expect(calls).toBe(2);
});

test("optional records preserve presence in native cache identities and snapshot mixed Dates", async () => {
  let calls = 0;
  const q = createTransportQuery(
    query,
    async (value: { id?: string | null; date?: Date }) => ({
      calls: ++calls,
      hasId: Object.hasOwn(value, "id"),
      isUndefined: value.id === undefined,
      milliseconds: value.date?.getTime() ?? null,
    }),
    "review-optional-record",
  );
  const inputs = [{}, { id: undefined }, { id: null }];
  expect(new Set(inputs.map((value) => q.keyFor(value))).size).toBe(3);
  for (const [index, value] of inputs.entries()) {
    expect(await q(value)).toMatchObject({
      calls: index + 1,
      hasId: index > 0,
      isUndefined: index < 2,
    });
  }
  expect((await q({ id: undefined })).calls).toBe(2);
  const date = new Date(123);
  const pending = q({ id: undefined, date });
  date.setTime(456);
  expect(await pending).toMatchObject({
    calls: 4,
    hasId: true,
    isUndefined: true,
    milliseconds: 123,
  });
  expect(await q({ id: undefined, date })).toMatchObject({ calls: 5, milliseconds: 456 });
});

test("own __proto__ query arguments cannot alias records where that property is absent", async () => {
  let calls = 0;
  const q = createTransportQuery(
    query,
    async (value: unknown) => ({ calls: ++calls, value }),
    "review-own-proto",
  );
  const present = JSON.parse('{"nested":{"__proto__":{"retained":true},"constructor":"data"}}');
  const absent = { nested: { constructor: "data" } };
  expect(q.keyFor(present)).not.toBe(q.keyFor(absent));
  expect(new Headers({ "X-Revalidate": q.keyFor(present) }).get("X-Revalidate")).toBe(
    q.keyFor(present),
  );
  const pending = q(present);
  present.nested["__proto__"].retained = false;
  expect(await pending).toEqual({
    calls: 1,
    value: JSON.parse('{"nested":{"__proto__":{"retained":true},"constructor":"data"}}'),
  });
  expect(await q(absent)).toEqual({ calls: 2, value: absent });
  expect((await q(present)).calls).toBe(3);
  const ordinary = { text: '"__proto__": is only text', constructor: "data" };
  expect(q.keyFor(ordinary)).toBe(
    query(async (_value: unknown) => null, "review-own-proto").keyFor(ordinary),
  );
});
