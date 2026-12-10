#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const rootRequire = createRequire(join(root, "package.json"));
const styleRequire = createRequire(join(root, "packages/style-engine/package.json"));

// The existing integration fixtures resolve optional native packages directly.
// Find their pinned pnpm dependency directories without adding workspace links.
function dependencyDirectory(require, name, specifier = name) {
  let packageRoot = dirname(require.resolve(specifier));
  while (packageRoot !== dirname(packageRoot)) {
    const manifest = join(packageRoot, "package.json");
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === name) {
      return resolve(packageRoot, name.startsWith("@") ? "../.." : "..");
    }
    packageRoot = dirname(packageRoot);
  }
  throw new Error(`Cannot locate installed dependency ${name}`);
}

const child = spawn(
  process.execPath,
  [
    "--import",
    join(root, "packages/solid-kernel/test/runtime-globals.mjs"),
    "--import",
    rootRequire.resolve("tsx"),
    join(root, "packages/cli/test/agent-prompt-export.mts"),
    ...process.argv.slice(2),
  ],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_PATH: [
        dependencyDirectory(styleRequire, "@tailwindcss/oxide"),
        dependencyDirectory(styleRequire, "lightningcss"),
        process.env.NODE_PATH,
      ]
        .filter(Boolean)
        .join(delimiter),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
});
