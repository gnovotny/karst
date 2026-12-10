import { expect, test } from "vitest";
import { deriveProject } from "../src/project-derive";

const pins = {
  programId: "program:reserved-query-key",
  activationId: "activation:reserved-query-key",
};

function managedSource(key: string): string {
  return `import { query } from "@solidjs/router";
export function load(id: string): string { "use server"; return id; }
export const read = query(load, ${JSON.stringify(key)});
export function App() { return <div>Ready</div>; }`;
}

test("managed query names reserve the typed native cache separator with exact repair metadata", async () => {
  const routerKey = "tasks~karst~typed-arguments";
  const source = managedSource(routerKey);
  const start = source.indexOf("query(load,");
  const end = source.indexOf(");", start) + 1;
  const params = { reason: "reserved-key", path: "src/App.tsx", start, end, routerKey };
  await expect(
    deriveProject([{ path: "src/App.tsx", source }], { routing: undefined, artifactPins: pins }),
  ).rejects.toMatchObject({
    code: "KST_ROUTER_QUERY_KEY_INVALID",
    fault: "user",
    reason: "reserved-key",
    message: expect.stringContaining(`The key ${JSON.stringify(routerKey)} of the`),
    params,
    repair: { id: "bind-static-router-query-key", params },
  });
});

test("ordinary managed names and shadowed query functions keep their existing admission", async () => {
  const project = await deriveProject(
    [{ path: "src/App.tsx", source: managedSource("tasks~ordinary~") }],
    { routing: undefined, artifactPins: pins },
  );
  expect(project.nativeRouterQueries?.queries.map((row) => row.routerKey)).toEqual([
    "tasks~ordinary~",
  ]);
  const local = await deriveProject(
    [
      {
        path: "src/App.tsx",
        source: `
function query(value: string, key: string): string { return value + key; }
export function App() { return <div>{query("ready", "tasks~karst~local")}</div>; }`,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  expect(local.nativeRouterQueries?.queries).toEqual([]);
});
