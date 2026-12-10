/**
 * NF's generated declaration boundary for the public collection API.
 *
 * Collection facts are supplied by the caller that owns the shape projection.
 * NF only emits the supplied facts; it does not rediscover declarations or
 * import the daemon/shape packages.
 */
import { describe, expect, test } from "vitest";

import { DtsProjectionError, emitCollectionDts, emitProjectDialectDts } from "../src/dts";
import type { CollectionDtsFacts } from "../src/dts";
import { formatDiagnostics, typecheckProjectFiles } from "../src/testing";

const WITHHOLDS_STORAGE = { topicNames: ["catalog", "diagnostics"] } as const;
const TEACHES_STORAGE = { topicNames: ["catalog", "diagnostics", "storage"] } as const;

const FACTS: CollectionDtsFacts = {
  generation: "shape:test-generation",
  collections: {
    users: {
      descriptors: {
        name: { type: "text", required: true },
      },
    },
    tasks: {
      descriptors: {
        title: { type: "text", required: true },
        status: { type: "enum", values: ["open", "done"], required: true, default: "open" },
        owner: { type: "relationship", collection: "users" },
      },
    },
  },
  nativeExports: [{ name: "tasks" }, { name: "users" }],
};

const COLLECTION_SOURCE = `
import { create, find } from "karst/db";

export async function read() {
  const rows = await find({
    collection: "tasks",
    where: { status: { equals: "open" } },
    select: { title: true, owner: { select: { name: true } } },
  });
  await create({ collection: "tasks", data: { title: "Review", ownerId: null } });
  const title: string | null = rows[0]!.title;
  const owner: { name: string | null } | null = rows[0]!.owner;
  return { title, owner };
}
`;

describe("the generated collection declaration surface", () => {
  test("raw authoring dialect does not reintroduce retired entity, t, or DB names", () => {
    const dialect = emitProjectDialectDts(WITHHOLDS_STORAGE);
    expect(dialect).not.toContain("declare function entity");
    expect(dialect).not.toContain("declare const t:");
    expect(dialect).not.toContain("declare const DB");
  });

  test("caller-supplied collection facts typecheck ordinary operations and strict negatives", () => {
    const declarations = emitCollectionDts(FACTS, WITHHOLDS_STORAGE);
    const diagnostics = typecheckProjectFiles(
      [
        { path: "app/main.ts", text: COLLECTION_SOURCE },
        {
          path: "app/negative.ts",
          text: `
import { find, create } from "karst/db";
// @ts-expect-error unknown collection names are not an open string API
find({ collection: "missing" });
// @ts-expect-error enum members come from the supplied collection facts
find({ collection: "tasks", where: { status: { equals: "queued" } } });
// @ts-expect-error required fields cannot be omitted
create({ collection: "tasks", data: {} });
// @ts-expect-error public collection declarations do not grant Node ambient globals
process.cwd();
// @ts-expect-error the authoring fixture has no Node module declarations
import { readFile } from "node:fs/promises";
`,
        },
      ],
      declarations,
    );
    expect(diagnostics, formatDiagnostics(diagnostics)).toEqual([]);
  }, 20_000);

  test("native schema exports are emitted from the same supplied collection facts", () => {
    const declarations = emitCollectionDts(FACTS, WITHHOLDS_STORAGE);
    expect(declarations).toContain('export { __collection0 as "tasks" };');
    expect(declarations).toContain('export { __collection1 as "users" };');
    expect(declarations).toContain('readonly "tasks":');
    expect(declarations).toContain('readonly "users":');
    expect(declarations).toContain("shape:test-generation");
  });

  test("storage capability is taught only by the served roster", () => {
    const withheld = emitCollectionDts(FACTS, WITHHOLDS_STORAGE);
    const taught = emitCollectionDts(FACTS, TEACHES_STORAGE);
    expect(withheld).not.toContain("readonly blob: true;");
    expect(taught).toContain("readonly blob: true;");
    expect(withheld).not.toContain("EntityFieldBuilder");
    expect(taught).not.toContain("EntityFieldBuilder");
  });

  test("className typechecks with the type of class in the project's own karst-env.d.ts alone", () => {
    // Real projects `tsc -p tsconfig.json` this file alone (`project-type-generation.ts`,
    // `create-templates.ts`'s `jsxImportSource: "@solidjs/web"`) — `emitProjectDialectDts` is a
    // checker temp-workdir file this proof does not need.
    const declarations = emitCollectionDts(FACTS, WITHHOLDS_STORAGE);
    const diagnostics = typecheckProjectFiles(
      // `export` makes this an external module: TypeScript's automatic-runtime JSX resolution
      // (TS2875) only synthesizes the implicit `.../jsx-runtime` import for external modules, and
      // real authored files always import something.
      [{ path: "app/main.tsx", text: 'export const root = <div className="p-4" />;\n' }],
      declarations,
      "karst-collection-dts-classname-",
      { jsxImportSource: "@solidjs/web" },
    );
    expect(diagnostics, formatDiagnostics(diagnostics)).toEqual([]);
  }, 20_000);

  test("the dialect declares the caller's id, name and email on currentUser()", () => {
    const diagnostics = typecheckProjectFiles(
      [
        { path: "dialect-env.d.ts", text: emitProjectDialectDts(WITHHOLDS_STORAGE) },
        {
          path: "app/user.ts",
          text: `
import { currentUser } from "karst/auth";
export function who(): string {
  const name: string | undefined = currentUser()?.name;
  const email: string | undefined = currentUser()?.email;
  return name || email || (currentUser()?.id ?? "signed out");
}
`,
        },
      ],
      emitCollectionDts(FACTS, WITHHOLDS_STORAGE),
      "karst-dialect-current-user-",
    );
    expect(diagnostics, formatDiagnostics(diagnostics)).toEqual([]);
  }, 20_000);

  test("className still typechecks with both the dialect dts and the collection dts loaded (checker)", () => {
    // The checker loads `emitProjectDialectDts`'s output alongside `karst-env.d.ts`. Both nest the
    // same augmentation inside `declare module "karst"`; two identical optional-property
    // declarations on `@solidjs/web/jsx-runtime`'s `ElementAttributes<T>` must merge, not
    // conflict.
    const dialect = emitProjectDialectDts(WITHHOLDS_STORAGE);
    const declarations = emitCollectionDts(FACTS, WITHHOLDS_STORAGE);
    const diagnostics = typecheckProjectFiles(
      [
        { path: "dialect-env.d.ts", text: dialect },
        { path: "app/main.tsx", text: 'export const root = <div className="p-4" />;\n' },
      ],
      declarations,
      "karst-collection-dts-classname-both-",
      { jsxImportSource: "@solidjs/web" },
    );
    expect(diagnostics, formatDiagnostics(diagnostics)).toEqual([]);
  }, 20_000);

  test("an unreadable serving projection refuses with a coded emitter error", () => {
    const emitUnchecked = emitProjectDialectDts as unknown as (projection: unknown) => string;
    for (const projection of [null, {}, { topicNames: null }, { topicNames: [1] }]) {
      expect(() => emitUnchecked(projection), JSON.stringify(projection)).toThrow(
        DtsProjectionError,
      );
    }
    expect(emitProjectDialectDts(WITHHOLDS_STORAGE)).toContain('declare module "karst"');
  });
});
