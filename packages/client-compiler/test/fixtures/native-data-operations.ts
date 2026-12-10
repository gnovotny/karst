/**
 * T7A authored source fixture.
 *
 * This is deliberately source-only. The generated reference, Router tree,
 * single-flight publication, transport and database store remain owned by
 * the test that consumes this fixture.
 */

export const NATIVE_DATA_DATABASES = ["pglite", "postgres"] as const;

export type NativeDataDatabase = (typeof NATIVE_DATA_DATABASES)[number];

export interface NativeDataFixtureSource {
  readonly path: string;
  readonly source: string;
}

/**
 * One native Solid source module containing the server functions, Router
 * projections and route preload used by the generated witnesses.
 *
 * `label` only changes returned fixture data. It does not select authority or
 * alter the generated roster, so each database vehicle exercises the same
 * authored source and admitted identities.
 */
export function nativeDataOperationsSources(label: string): readonly NativeDataFixtureSource[] {
  const encodedLabel = JSON.stringify(label);
  return Object.freeze([Object.freeze({
    path: "app/main.tsx",
    source: [
      'import { action, createRouter, query } from "@solidjs/router";',
      'import { createMemo } from "solid-js";',
      `export async function saveTask(prefix: string, form: URLSearchParams): Promise<{ readonly saved: string }> { "use server"; return { saved: prefix }; }`,
      `export async function loadTasks(): Promise<readonly string[]> { "use server"; return [${encodedLabel}]; }`,
      'export const save = action(saveTask, "native-data-save");',
      'export const tasks = query(loadTasks, "native-data-tasks");',
      "export function App() {",
      "  const rows = createMemo(() => tasks());",
      '  return <main id="native-data-app">',
      '    <form id="native-data-form" action={save.with("form")} method="post">',
      '      <input name="value" value="form" />',
      '      <button type="submit">save</button>',
      "    </form>",
      '    <button id="native-data-imperative" type="button" onClick={() => void save("imperative")}>imperative</button>',
      '    <output id="native-data-value">{rows()}</output>',
      "  </main>;",
      "}",
      'const Router = createRouter({ routes: [{ path: "/", component: App, preload: () => tasks() }] });',
      "export default function Root() { return <Router>{(props) => props.children}</Router>; }",
      "",
    ].join("\n"),
  })]);
}
