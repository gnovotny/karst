// The release loads TypeScript at its first property read (`deferredTypeScriptPlugin`,
// `assemble-release.mjs`), and a restart restores normal forms without normalizing, so importing the
// package must read no TypeScript property.
import { expect, it, vi } from "vitest";

const READ = vi.hoisted(() => [] as PropertyKey[]);

vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { readonly default: typeof actual }).default, {
    get(target, property, receiver) {
      READ.push(property);
      return Reflect.get(target, property, receiver);
    },
  });
  return { ...actual, default: compiler };
});

it("importing the package reads no TypeScript property until it normalizes", async () => {
  const { normalizeSource } = await import("../src/index");
  const { EMPTY_CATALOG_RECORDS } = await import("./support/catalog-records");
  expect(READ).toEqual([]);
  // The class modifier tables build at the first class member.
  await normalizeSource("export class Point {\n  static readonly origin = 0;\n}\n", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  expect(READ).toContain("SyntaxKind");
});
