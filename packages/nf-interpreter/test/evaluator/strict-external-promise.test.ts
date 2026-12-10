import { describe, expect, test } from "vitest";
import {
  declarationLocalNames,
  type LinkedBinding,
  type NfRecordView,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { normalizeSource } from "../../../nf-transform/src/index";
import { FuelMeter, instantiateInterpreter } from "../../src/evaluator/index";
import { val } from "./helpers";

/** Strict linked runtime ingress, with an admitted same-image external ESM call slot. */
async function viewFor(statement: string): Promise<NfRecordView> {
  const module = await normalizeSource(
    `function external() {} function entry() { const pending = external(); ${statement} return 7; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const body = module.children.filter((node) => declarationLocalNames(node)[0] !== "external");
  const binding: LinkedBinding = {
    kind: "external-export",
    from: { modulePath: "app.ts", localName: "external" },
    target: { kind: "same-image", partitionId: "esm" },
    targetModulePath: "esm.ts",
    exportName: "external",
    callAbi: "linked-call/1",
  };
  const entry = {
    entryId: "entry",
    target: { modulePath: "app.ts", localName: "entry" },
    callAbi: "linked-call/1" as const,
  };
  return {
    abi: "nf-application/2",
    linkerAbi: "nf-linker/2",
    project: {
      files: [{ path: "app.ts", module, imports: [] }],
      exports: [{ name: "entry", modulePath: "app.ts" }],
    },
    partition: {
      partitionId: "strict",
      projection: "server",
      ownedModules: [{ modulePath: "app.ts", moduleId: module.id }],
      owned: body.flatMap((node) =>
        declarationLocalNames(node).map((localName) => ({
          modulePath: "app.ts",
          localName,
          nodeId: node.id,
          cellKind: "definition" as const,
        })),
      ),
      entries: [
        {
          entryId: "entry",
          modulePath: "app.ts",
          exportName: "entry",
          callAbi: "linked-call/1",
        },
      ],
      externalPartitions: [],
      partitionDependencyEdges: [],
      environment: [],
    },
    modules: [{ path: "app.ts", body, exports: [{ exportName: "entry", localName: "entry" }] }],
    bindings: [binding],
    initialization: [
      { kind: "allocate", modulePath: "app.ts" },
      { kind: "hoist", modulePath: "app.ts", localName: "entry" },
      { kind: "alias", binding },
      { kind: "evaluate", modulePath: "app.ts" },
    ],
    entries: [entry],
  };
}

describe("strict external Promise mutation (#1031)", () => {
  test.each([
    ["member assignment", "pending.then = () => 42;"],
    ["indexed assignment", "pending['then'] = () => 42;"],
    ["compound assignment", "pending.count += 1;"],
    ["postfix update", "pending.count++;"],
    ["prefix update", "--pending.count;"],
    ["Object.assign", "Object.assign(pending, { then: () => 42 });"],
  ])("strict %s cannot mutate the ESM callee's own Promise", async (_kind, statement) => {
    const original = Object.assign(Promise.resolve(1), { count: 1 });
    const then = original.then;
    const instance = instantiateInterpreter(
      await viewFor(statement),
      {
        resolveEnvironment: () => {
          throw new Error("unexpected environment binding");
        },
        resolveExternal: () => () => original,
        exposeClosure: (closure) => closure,
        importCallable: (callable) => callable,
      },
      { meter: new FuelMeter(100_000), cancelled: () => false },
    );
    let thrown: unknown;
    try {
      instance.invoke("entry", [], {
        instanceId: "test",
        requestId: "test",
        capabilities: {},
        meter: new FuelMeter(100_000),
        cancelled: () => false,
      });
    } catch (error) {
      thrown = error;
    } finally {
      instance.dispose();
    }
    expect(original.then).toBe(then);
    expect(original.count).toBe(1);
    expect(thrown).toMatchObject({ code: "KST_FROZEN_VALUE_MUTATED" });
    // A relaxed caller may share this Promise; enforcing strict writes cannot freeze it in place.
    expect(Object.isFrozen(original)).toBe(false);
    original.count = 2;
    expect(original.count).toBe(2);
  });

  test("readonly tracking preserves exact Promise identity and host mutation", async () => {
    const original = Object.assign(Promise.resolve(1), { count: 1 });
    const instance = instantiateInterpreter(
      await viewFor("return pending;"),
      {
        resolveEnvironment: () => {
          throw new Error("unexpected environment binding");
        },
        resolveExternal: () => () => original,
        exposeClosure: (closure) => closure,
        importCallable: (callable) => callable,
      },
      { meter: new FuelMeter(100_000), cancelled: () => false },
    );
    try {
      const result = instance.invoke("entry", [], {
        instanceId: "test",
        requestId: "test",
        capabilities: {},
        meter: new FuelMeter(100_000),
        cancelled: () => false,
      });
      expect(result.value).toBe(original);
      original.count = 2;
      expect(original.count).toBe(2);
      await expect(original).resolves.toBe(1);
    } finally {
      instance.dispose();
    }
  });

  test.each([
    ["nested mutation", "pending.meta.count++;"],
    ["indexed read", "pending['meta'].count++;"],
    ["optional read", "const meta = pending?.meta; meta.count++;"],
    ["destructuring", "const { meta } = pending; meta.count++;"],
    ["own accessor", "pending.secret;"],
    ["own function", "pending.effect();"],
    ["JSON walk", "JSON.stringify({ pending });"],
    ["values", "Object.values(pending);"],
    ["null-prototype values", "Object.values(pending)[0].count++;"],
    ["entries", "Object.entries(pending);"],
    ["keys", "Object.keys(pending);"],
    ["spread", "const copy = { ...pending };"],
    ["rest", "const { ...copy } = pending;"],
    ["assign source", "Object.assign({}, pending);"],
    ["fromEntries data entry", "Object.fromEntries([pending]).meta.count++;"],
    ["fromEntries accessor entry", "Object.fromEntries([pending]).meta.count++;"],
    ["fromEntries key coercion", "Object.fromEntries([[pending, 1]]);"],
    ["fromEntries nested key coercion", "Object.fromEntries([[[pending], 1]]);"],
    ["hasOwn nested key coercion", "Object.hasOwn({}, [pending]);"],
  ])("strict %s cannot inspect host-owned Promise properties", async (_kind, statement) => {
    const meta = { count: 1 };
    let effects = 0;
    const original = Object.assign(Promise.resolve(1), {
      meta,
      effect() {
        effects++;
      },
      [Symbol.toPrimitive]() {
        effects++;
        return "key";
      },
    });
    // External ESM admission uses the native Promise brand, independent of its prototype.
    if (_kind === "null-prototype values") Object.setPrototypeOf(original, null);
    void Object.defineProperty(original, "secret", {
      enumerable: true,
      get() {
        effects++;
        return meta;
      },
    });
    void Object.assign(original, { 0: "meta", 1: meta });
    if (_kind === "fromEntries accessor entry") {
      void Object.defineProperty(original, "1", {
        get() {
          effects++;
          return meta;
        },
      });
    }
    const instance = instantiateInterpreter(
      await viewFor(statement),
      {
        resolveEnvironment: () => {
          throw new Error("unexpected environment binding");
        },
        resolveExternal: () => () => original,
        exposeClosure: (closure) => closure,
        importCallable: (callable) => callable,
      },
      { meter: new FuelMeter(100_000), cancelled: () => false },
    );
    try {
      expect(() =>
        instance.invoke("entry", [], {
          instanceId: "test",
          requestId: "test",
          capabilities: {},
          meter: new FuelMeter(100_000),
          cancelled: () => false,
        }),
      ).toThrowError(expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }));
      expect(meta.count).toBe(1);
      expect(effects).toBe(0);
      expect(Object.isFrozen(original)).toBe(false);
      expect(Object.isFrozen(meta)).toBe(false);
    } finally {
      instance.dispose();
    }
  });

  test("fromEntries converts primitive keys and keeps the result mutable", async () => {
    expect(
      await val(`
      const result = Object.fromEntries([["name", 1], [2, 3], [true, 4], [null, 5]]);
      result.extra = 6;
      [result.name, result[2], result.true, result.null, result.extra];
    `),
    ).toEqual([1, 3, 4, 5, 6]);
  });
});
