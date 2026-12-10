import { describe, expect, test } from "vitest";

import type { ProjectSource } from "@karst/nf-transform";
import { deriveProject } from "../src/project-derive";

const PINS = Object.freeze({
  programId: "program-query-text",
  activationId: "activation-query-text",
});

/** The collection module of the volunteer-rota trial (live-brief 2026-11-27). */
const SHIFTS_MODULE = {
  path: "src/server/shifts.ts",
  source: [
    'import { collection } from "karst/db";',
    "",
    'export const shifts = collection("shifts", { date: { required: true, type: "date" }, role: { required: true, type: "text" } });',
    "",
  ].join("\n"),
};

function routeModule(declarations: readonly string[]): ProjectSource[number] {
  return {
    path: "src/routes/index.tsx",
    source: [
      'import { shifts } from "../server/shifts";',
      'import { query } from "@solidjs/router";',
      'import { createMemo, For } from "solid-js";',
      "",
      ...declarations,
      "",
      "export default function Home() {",
      "  const rows = createMemo(() => getShifts());",
      "  return <ul><For each={rows()}>{(shift) => <li>{String(shift.date)}</li>}</For></ul>;",
      "}",
      "",
    ].join("\n"),
  };
}

async function refusalOf(files: ProjectSource): Promise<Error & { code?: string }> {
  try {
    await deriveProject(files, { routing: undefined, artifactPins: PINS });
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("expected a refusal");
}

describe("KST_ROUTER_QUERY_SOURCE_INVALID text", () => {
  test('a named source without "use server" names the function, its line:column and the GET form', async () => {
    // templates-first.volunteer-rota frame 2538: the source is a plain async arrow.
    const route = routeModule([
      'const listShifts = async () => shifts.find({ orderBy: { date: "asc" } });',
      'const getShifts = query(listShifts, "upcoming-shifts");',
    ]);
    const error = await refusalOf([SHIFTS_MODULE, route]);
    expect(error.code).toBe("KST_ROUTER_QUERY_SOURCE_INVALID");
    expect(error.message).toBe(
      "KST_ROUTER_QUERY_SOURCE_INVALID: The query source `listShifts` at src/routes/index.tsx:6:25 is not a " +
        'server function: a `query(fn, key)` source runs on the server, so its body starts with "use server". ' +
        "Where `listShifts` is declared, write it as " +
        '`const listShifts = GET(async () => { "use server"; return find({ collection: "<the name passed to collection(...)>" }); });` ' +
        '(`import { GET } from "@solidjs/web/server-functions"` and `import { find } from "karst/db"`; export it when another module imports it). ' +
        "A `collection(...)` value is a schema only: read rows with `find`, which takes `where`, `sort` and `limit` (topic `data`). " +
        'Then pass it: `query(listShifts, "upcoming-shifts")`.',
    );
  });

  test('an inline source without "use server" says so and gives the same form', async () => {
    // templates-first.volunteer-rota frame 2218.
    const route = routeModule([
      'const getShifts = query(async () => shifts.find({ orderBy: { date: "asc" } }), "upcoming-shifts");',
    ]);
    const error = await refusalOf([SHIFTS_MODULE, route]);
    expect(error.code).toBe("KST_ROUTER_QUERY_SOURCE_INVALID");
    expect(error.message).toContain("src/routes/index.tsx:5:25");
    expect(error.message).toContain("The query source (an inline function) at");
    expect(error.message).toContain("Declare it at module level as `const loadRows = GET(");
    expect(error.message).toContain('query(loadRows, "upcoming-shifts")');
  });

  test("the form the refusal gives is admitted", async () => {
    const route = routeModule([
      'import { GET } from "@solidjs/web/server-functions";',
      'import { find } from "karst/db";',
      'const listShifts = GET(async () => { "use server"; return find({ collection: "shifts" }); });',
      'const getShifts = query(listShifts, "upcoming-shifts");',
    ]);
    await expect(
      deriveProject([SHIFTS_MODULE, route], { routing: undefined, artifactPins: PINS }),
    ).resolves.toBeDefined();
  });

  test("a component-local alias as the source is named, with the call's key", async () => {
    const error = await refusalOf([
      {
        path: "app/board.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'export async function loadTasks(): Promise<string> { "use server"; return "ok"; }',
          "export function Board() {",
          "  const load = loadTasks;",
          '  const tasks = withLiveRefresh(query(load, "board"));',
          "  return <p>{String(tasks.key)}</p>;",
          "}",
          "",
        ].join("\n"),
      },
    ]);
    expect(error.message).toContain(
      "The query source `load` at app/board.tsx:6:39 is not a server function named directly",
    );
    expect(error.message).toContain(
      "Declare it at module level, outside every component and function, as `const load = GET(",
    );
    expect(error.message).toContain('query(load, "board")');
  });
});
