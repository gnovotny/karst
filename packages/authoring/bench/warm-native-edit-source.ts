const N = Number(process.env.PERF_N ?? "10");
/** `BENCH_EXECUTOR=interpreter` leaves server modules to the project default. */
const SERVER_DIRECTIVES = process.env.BENCH_EXECUTOR === "interpreter" ? "" : `"use esm";\n`;
/** Bench project; pages i < readers also read `q0` through `createAsync`. */
export function perfSources(n = N, edit = 0, readers = 0) {
  const files: { path: string; source: string }[] = [];
  for (let i = 0; i < n; i++) {
    files.push({
      path: `src/ops${i}.ts`,
      source: `"use server";
${SERVER_DIRECTIVES}export async function save${i}(id: string): Promise<boolean> { return id.length > ${i}; }
export async function load${i}(key: string): Promise<string> { return key + "${i}"; }
`,
    });
    files.push({
      path: `src/data${i}.ts`,
      source: `import { action, query } from "@solidjs/router";
import { save${i}, load${i} } from "./ops${i}";
export const act${i} = action(save${i}, "act${i}");
export const q${i} = query(load${i}, "q${i}");
`,
    });
    const reads = i < readers;
    files.push({
      path: `src/page${i}.tsx`,
      source: `import { useAction${reads ? ", createAsync" : ""} } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { act${i}, q${i} } from "./data${i}";
${reads && i !== 0 ? `import { q0 } from "./data0";\n` : ""}export function Page${i}() {
  const run = useAction(act${i});
  const [n, setN] = createSignal(${i === 0 ? edit : 0});
${reads ? `  const v = createAsync(() => q0("r${i}"));\n` : ""}  const label = createMemo(() => "p${i}:" + n()${reads ? ' + (v() ?? "")' : ""});
  return <button onClick={() => { setN(n() + 1); void run("a"); }}>{label()}</button>;
}
`,
    });
    files.push({
      path: `src/util${i}.ts`,
      source: `export function fmt${i}(value: number): string { return "u${i}-" + value; }
export const K${i} = ${i};
`,
    });
  }
  files.push({
    path: "src/App.tsx",
    source: `import { defineRoutes } from "@solidjs/router";
${Array.from({ length: n }, (_, i) => `import { Page${i} } from "./page${i}";\nimport { q${i} } from "./data${i}";`).join("\n")}
export function App() { return <main>app</main>; }
export const routes = defineRoutes([
  { path: "/", component: App },
${Array.from({ length: n }, (_, i) => `  { path: "/p${i}", preload: () => q${i}("x"), component: Page${i} },`).join("\n")}
]);
`,
  });
  return files;
}
