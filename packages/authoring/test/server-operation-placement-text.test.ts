import { describe, expect, test } from "vitest";

import type { ProjectSource } from "@karst/nf-transform";
import { deriveProject } from "../src/project-derive";

const PINS = Object.freeze({
  programId: "program-placement-text",
  activationId: "activation-placement-text",
});

async function refusalOf(files: ProjectSource): Promise<Error & { code?: string }> {
  try {
    await deriveProject(files, { routing: undefined, artifactPins: PINS });
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("expected a refusal");
}

describe("KST_SERVER_FUNCTION_INVALID placement text", () => {
  // hand-written.recipe-box.1 (run 20261127T181832856Z-08d49a, frames 3040 and 3400): a route
  // module read a record through `findById` in a plain `const` arrow; the refusal named no file,
  // line or fix, and the model rewrote another module and got the same refusal again.
  test("a karst/db call outside a server function names its file, line:column, declaration and the GET form", async () => {
    const route = {
      path: "src/App.tsx",
      source: [
        'import { createMemo } from "solid-js";',
        'import { findById } from "karst/db";',
        'const getRecipe = (id: string) => findById({ collection: "recipe", id });',
        "export default function App() {",
        '  const row = createMemo(() => getRecipe("r1"));',
        "  return <main>{String(row())}</main>;",
        "}",
        "",
      ].join("\n"),
    };
    const error = await refusalOf([route]);
    expect(error.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(error.message).toBe(
      "KST_SERVER_FUNCTION_INVALID: `findById`, a karst/db collection operation, runs only inside a server function " +
        "or inside a top-level function that only server functions call; its use in `getRecipe` in src/App.tsx is in neither. " +
        "Write `getRecipe` as a server function: " +
        '`const getRecipe = GET(async (id: string) => { "use server"; return findById(...); });` ' +
        '(`import { GET } from "@solidjs/web/server-functions"`; export it when another module imports it). ' +
        'Read it through a Router query declared at module level, `const getRecipeQuery = query(getRecipe, "getRecipe");`, ' +
        "and in the component call `getRecipeQuery(id)` where it called `getRecipe(id)`, as `const row = createMemo(() => getRecipeQuery(params.id));`. " +
        'Check: the result\'s status is "saved". (candidate src/App.tsx:3:35)',
    );
    expect((error as { repair?: { params?: object } }).repair?.params).toMatchObject({
      reason: "imported collection operation requires a compiled server function",
      callSite: "findById",
      modulePath: "src/App.tsx",
      candidateFile: "src/App.tsx",
      candidateLine: 3,
      candidateColumn: 35,
    });
  });

  /** The text of the refusal of `source` as src/App.tsx, before its position. */
  const textOf = async (source: readonly string[]) =>
    (
      await refusalOf([{ path: "src/App.tsx", source: [...source, ""].join("\n") }])
    ).message.replace(/ \(candidate [^)]*\)$/u, "");

  test("a write gets the server function a Router action calls; a component or a value gets a new server function", async () => {
    expect(
      await textOf([
        'import { create } from "karst/db";',
        'function addPlant(name: string) { return create({ collection: "plant", data: { name } }); }',
        'export default function App() { return <button onClick={() => addPlant("x")}>Add</button>; }',
      ]),
    ).toBe(
      "KST_SERVER_FUNCTION_INVALID: `create`, a karst/db collection operation, runs only inside a server function " +
        "or inside a top-level function that only server functions call; its use in `addPlant` in src/App.tsx is in neither. " +
        'Write `addPlant` as a server function: `export async function addPlant(id: string) { "use server"; await create(...); }`. ' +
        "Call it through a Router action declared at module level, `const addPlantAction = action(addPlant);`; " +
        'in the component, bind `const runAddPlant = useAction(addPlantAction);` (`import { action, useAction } from "@solidjs/router"`) ' +
        "and call `runAddPlant(id)` where it called `addPlant(id)`. " +
        'Check: the result\'s status is "saved".',
    );
    expect(
      await textOf([
        'import { find } from "karst/db";',
        "export default function App() {",
        '  const rows = find({ collection: "plant" });',
        "  return <main>{String(rows)}</main>;",
        "}",
      ]),
    ).toBe(
      "KST_SERVER_FUNCTION_INVALID: `find`, a karst/db collection operation, runs only inside a server function " +
        "or inside a top-level function that only server functions call; its use in `App` in src/App.tsx is in neither. " +
        'Move the use into a server function: `const loadRows = GET(async (id: string) => { "use server"; return find(...); });` ' +
        '(`import { GET } from "@solidjs/web/server-functions"`; export it when another module imports it). ' +
        'Read it through a Router query declared at module level, `const loadRowsQuery = query(loadRows, "loadRows");`, ' +
        "and in the component call `loadRowsQuery(id)`, as `const row = createMemo(() => loadRowsQuery(params.id));`. " +
        'Check: the result\'s status is "saved".',
    );
    expect(
      await textOf([
        'import { find } from "karst/db";',
        'const rows = find({ collection: "plant" });',
        "export default function App() { return <main>{String(rows)}</main>; }",
      ]),
    ).toContain(
      "its use in `rows` in src/App.tsx is in neither. Move the use into a server function: `const loadRows = GET(",
    );
  });
});
