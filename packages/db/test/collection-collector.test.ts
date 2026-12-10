import { describe, expect, test, vi } from "vitest";

import { collection } from "../src/collection-authoring";
import { collectCollectionDeclarations } from "../src/collection-collector";
import { emitStandaloneSchemaFiles } from "../src/schema-emit";

type Fields = Readonly<Record<string, unknown>>;
type Declare = (
  name: string,
  fields: Fields,
  options?: { readonly title?: string; readonly access?: unknown },
) => unknown;

/** `collection()` as a program without the project's generated registry calls it. */
const declare = collection as unknown as Declare;
const FIELDS = { label: { type: "text" } };

/** The key the two bundles share; a test that spells it fails if it changes silently. */
const COLLECTOR = Symbol.for("karst.collection.collector");
const installed = () => Object.getOwnPropertySymbols(globalThis).includes(COLLECTOR);

describe("collectCollectionDeclarations", () => {
  test("returns what collection() returned while load ran, in call order", async () => {
    let first: unknown;
    let second: unknown;
    const declarations = await collectCollectionDeclarations(async () => {
      first = declare("first", FIELDS, { title: "label", access: { read: "public" } });
      await Promise.resolve();
      second = declare("second", FIELDS);
    });
    expect(declarations).toEqual([first, second]);
    expect(declarations[0]).toBe(first);
    expect(declarations[0]!.title).toBe("label");
    expect(declarations[0]!.access).toEqual({ read: "public" });
  });

  test("a second copy of the module records into the same collector", async () => {
    vi.resetModules();
    const fresh = await import("../src/collection-authoring");
    const freshCollector = await import("../src/collection-collector");
    expect(fresh.collection).not.toBe(collection);
    expect(freshCollector.collectCollectionDeclarations).not.toBe(collectCollectionDeclarations);

    // karst/db's copy records for schema-emit's copy, in either direction.
    const across = await collectCollectionDeclarations(() => {
      (fresh.collection as unknown as Declare)("across", FIELDS);
    });
    expect(across.map(({ name }) => name)).toEqual(["across"]);
    const back = await freshCollector.collectCollectionDeclarations(() => {
      declare("back", FIELDS);
    });
    expect(back.map(({ name }) => name)).toEqual(["back"]);
  });

  test("with no collector installed, collection() retains nothing", async () => {
    const value = declare("unobserved", FIELDS) as { readonly name: string };
    expect(value.name).toBe("unobserved");
    expect(installed()).toBe(false);
    await expect(collectCollectionDeclarations(() => undefined)).resolves.toEqual([]);
  });

  test.each([
    [
      "a synchronous throw",
      () => {
        throw new Error("load failed");
      },
    ],
    ["a rejection", () => Promise.reject(new Error("load failed"))],
  ])("removes the collector after %s", async (_name, load) => {
    await expect(collectCollectionDeclarations(load)).rejects.toThrow("load failed");
    expect(installed()).toBe(false);
    declare("after-failure", FIELDS);
    await expect(collectCollectionDeclarations(() => undefined)).resolves.toEqual([]);
  });

  test("removes the collector after load, so later calls are not recorded", async () => {
    const declarations = await collectCollectionDeclarations(() => declare("during", FIELDS));
    expect(installed()).toBe(false);
    declare("after", FIELDS);
    expect(declarations.map(({ name }) => name)).toEqual(["during"]);
  });

  test("refuses a collection inside a collection and keeps the outer one", async () => {
    const outer = await collectCollectionDeclarations(async () => {
      declare("before", FIELDS);
      await expect(collectCollectionDeclarations(() => undefined)).rejects.toThrow(
        "already being collected",
      );
      declare("afterward", FIELDS);
    });
    expect(outer.map(({ name }) => name)).toEqual(["before", "afterward"]);
  });

  test("collects unexported and unbound declarations when a module is evaluated", async () => {
    vi.resetModules();
    const declarations = await collectCollectionDeclarations(
      () => import("./fixtures/declares-collections"),
    );
    expect(declarations.map(({ name }) => name)).toEqual(["exported", "unexported", "unbound"]);
  });
});

describe("emitStandaloneSchemaFiles refusals", () => {
  test.each([
    [
      "a descriptor the shared field rules refuse",
      { name: "tasks", fields: { state: { type: "enum", values: [] } } },
      {
        code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
        repair: {
          id: "restructure-for-statement-lane",
          params: { reason: "entity-field-not-representable" },
        },
      },
    ],
    [
      "a title that names no field",
      { name: "tasks", fields: { label: { type: "text" } }, title: "missing" },
      {
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        fault: "user",
        repair: {
          id: "fix-collection-decl",
          params: { reason: "unknown-title-field", collection: "tasks", field: "missing" },
        },
      },
    ],
    [
      "an access rule the form refuses",
      { name: "tasks", fields: { label: { type: "text" } }, access: { read: "everyone" } },
      {
        code: "KST_COLLECTION_ACCESS_INVALID",
        fault: "user",
        repair: {
          id: "fix-collection-access",
          params: { reason: "unknown-key", collection: "tasks", path: "read" },
        },
      },
    ],
    [
      "an access rule that is not literal data",
      { name: "tasks", fields: { label: { type: "text" } }, access: { read: () => true } },
      {
        code: "KST_COLLECTION_ACCESS_INVALID",
        fault: "user",
        repair: {
          id: "fix-collection-access",
          params: { reason: "non-literal", collection: "tasks" },
        },
      },
    ],
  ])("decoder: %s", (_name, declaration, refusal) => {
    let caught: unknown;
    try {
      emitStandaloneSchemaFiles([declaration]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).toMatchObject(refusal);
    expect((caught as Error).message).toMatch(new RegExp(`^${refusal.code}: `, "u"));
  });

  test("the roster refuses a graph no single declaration shows", () => {
    expect(() =>
      emitStandaloneSchemaFiles([
        { name: "tasks", fields: { owner: { type: "relationship", collection: "users" } } },
      ]),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: {
          id: "fix-collection-decl",
          params: {
            reason: "missing-target",
            collection: "tasks",
            field: "owner",
            target: "users",
          },
        },
      }),
    );
    expect(() =>
      emitStandaloneSchemaFiles([
        { name: "tasks", fields: FIELDS },
        { name: "tasks", fields: FIELDS },
      ]),
    ).toThrowError(expect.objectContaining({ code: "KST_COLLECTION_DECLARATIONS_INVALID" }));
  });
});
