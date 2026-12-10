#!/usr/bin/env -S pnpm exec tsx
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { loadCatalogProgram } from "./catalog-program.mts";

/** Exports and vendor generation must finish before this source snapshot is selected. */
export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--check")) {
    console.error("usage: pnpm exec tsx scripts/catalog-generators.mts [--check]");
    return 2;
  }
  try {
    const started = performance.now();
    const loaded = loadCatalogProgram();
    console.log(`catalog: shared TypeScript program ${(performance.now() - started).toFixed(0)}ms`);
    // Import after the bootstrap subprocess has generated the sidecar-derived barrels.
    const { main: roster } = await import("./gen-solid-catalog-roster.mts");
    const { main: style } = await import("./gen-catalog-style.mts");
    const { main: ui } = await import("./gen-ui-style.mts");
    const { main: elements } = await import("./gen-derived-element-templates.mts");
    const { main: classes } = await import("./gen-catalog-component-classes.mts");
    let failed = false;
    // Element templates are catalog style inputs, so they are written before the style contract.
    for (const [name, run] of [
      ["roster", roster],
      ["element templates", elements],
      ["catalog style", style],
      ["UI style", ui],
      ["component classes", classes],
    ] as const) {
      const before = performance.now();
      const status = await run(argv, loaded);
      console.log(
        `catalog: ${status === 0 ? "PASS" : "FAIL"} ${name} ${(performance.now() - before).toFixed(0)}ms`,
      );
      if (status !== 0) {
        failed = true;
        if (argv[0] !== "--check") return status;
      }
    }
    return failed ? 1 : 0;
  } catch (error) {
    console.error(`catalog generators: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
