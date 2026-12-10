import { readFileSync } from "node:fs";

// `pnpm knip` runs production mode: only entries marked `prod` (suffix `!`) and package
// exports/bins reach code, so a module that only tests or scripts import is reported.
// `pnpm knip:all` also counts tests, scripts and harnesses as callers.
const prod = (...patterns: string[]): string[] => patterns.map((pattern) => `${pattern}!`);

// Release entries are spawned or bundled by path, so no import reaches them. The census owns that list,
// including the source modules behind each project export.
const census = JSON.parse(readFileSync("packages/karst/release-input-census.json", "utf8")) as {
  productionEntries: { source: string }[];
  projectExports: { sources: { path: string; entry?: boolean }[]; server?: { path: string } }[];
};
const releaseEntries = [
  ...census.productionEntries.map((entry) => entry.source),
  ...census.projectExports.flatMap((row) => [
    ...row.sources.filter((source) => source.entry !== false).map((source) => source.path),
    ...(row.server === undefined ? [] : [row.server.path]),
  ]),
];

function workspaceEntries(workspace: string, entries: string[] = []): string[] {
  const prefix = `${workspace}/`;
  const released = releaseEntries
    .filter((source) => source.startsWith(prefix))
    .map((source) => source.slice(prefix.length));
  return [...prod(...released), ...entries];
}

// Production mode analyzes source only; test and harness trees and Storybook stories (loaded by
// tools/storybook) are callers, never subjects.
const project = [
  "**/*.{ts,tsx,mts,cts,js,mjs,cjs}!",
  "!**/{test,tests,harness}/**!",
  "!**/*.stories.tsx!",
];
// Build-time inputs: read by codegen scripts or tsconfig paths, never shipped.
const withTooling = (...patterns: string[]): string[] => [
  ...project,
  ...patterns.map((pattern) => `!${pattern}!`),
];

// Vendored upstream trees and pages loaded by URL: their own export and resolution issues are not ours.
const opaque = [
  "packages/browser-runtime/src/node/guest/node-core/**",
  "packages/solid-kernel/**",
  "packages/catalog/src/solid/vendor/**",
  "packages/browser-runtime/harness/runtime/**",
  "packages/browser-runtime/{harness,web}/**",
];

const workspaces = Object.fromEntries(
  [
    "assistant",
    "auth",
    "browser-runtime",
    "browser-shell",
    "catalog",
    "chat",
    "classifier",
    "cli",
    "helm",
    "client-compiler",
    "client-runtime",
    "authoring",
    "db",
    "dependencies",
    "crypto",
    "authoring-surface",
    "nf-transform",
    "nf-effects",
    "nf-core",
    "nf-interpreter",
    "ts-checker",
    "os",
    "atlas",
    "project-service",
    "app-host",
    "server-operation",
    "style-engine",
    "karst",
  ].map((name) => [`packages/${name}`, { project, entry: workspaceEntries(`packages/${name}`) }]),
);

export default {
  workspaces: {
    // Root files are tooling: unsuffixed project patterns drop out of production mode.
    ".": {
      project: ["*.{ts,mts}", "scripts/**/*.{mjs,ts,mts}"],
      entry: ["scripts/**/*.{mjs,ts,mts}"],
    },
    // assemble-release.mjs scans the fork's source roots.
    "packages/solid-kernel": { project, entry: prod("**/*.{ts,tsx,js,mjs}") },
    ...workspaces,
    // assemble-release.mjs resolves platform.ts in place of @karst/os/node for the browser variant.
    "packages/browser-runtime": {
      project,
      entry: workspaceEntries("packages/browser-runtime", [
        ...prod(
          "src/node/guest/bootstrap.ts",
          "src/node/host/index.ts",
          "src/node/guest/node-core/**/*.{ts,js}",
        ),
        ...prod("src/platform.ts", "web/**/*.{js,cjs}"),
        "src/image-cli.ts",
        "scripts/*.mjs",
        "harness/**/*.{ts,js,mjs,mts,cjs}",
        "producer/**/*.js",
      ]),
    },
    "packages/browser-shell": {
      project,
      entry: workspaceEntries("packages/browser-shell", [
        ...prod("src/*-entry.ts", "src/entry.ts", "src/boot-guard.ts"),
        "build.mjs",
      ]),
      // build.mjs resolves the DM Sans files through createRequire, which knip does not follow.
      ignoreDependencies: ["@fontsource-variable/dm-sans"],
    },
    // Registry ui/ is reached by imports; example/ and block/ are demo scopes (public-surface.ts).
    // gen-template-tables.mts scans src/templates/ into tables.gen.ts; gen-derived-element-templates.mts
    // owns the element-derivations record.
    "packages/catalog": {
      project: withTooling(
        "src/solid-roster/{catalog-surface,guidance,guidance-utilities,formisch-guidance}.ts",
      ),
      entry: workspaceEntries("packages/catalog", [
        "src/solid/registry/{example,block}/**/*.{ts,tsx}",
        "src/templates/**/*.tsx",
        "src/templates/element-derivations.gen.ts",
      ]),
    },
    "packages/app-host": {
      project,
      entry: workspaceEntries("packages/app-host", [
        ...prod("src/main.ts", "src/module-insert-preparation.ts", "src/shape-activation.ts"),
        "build.mjs",
        "test/storage-serve-host-child.ts",
      ]),
    },
    // assemble-release.mjs resolves these in place of collection-runtime and pi-library; classifier-eval is a tsx CLI.
    "packages/db": {
      project,
      entry: workspaceEntries("packages/db", prod("src/collection-unbound.ts")),
    },
    "packages/project-service": {
      project,
      entry: workspaceEntries("packages/project-service", [
        ...prod("src/browser-pi-library.ts"),
        "scripts/*.mts",
      ]),
    },
    // gen-guidance.mjs and lint-profile-registry.mjs read the profile registry; no src module imports it.
    "packages/authoring-surface": {
      project: withTooling("src/{profile,registry/profile}.ts"),
      entry: workspaceEntries("packages/authoring-surface"),
    },
    "packages/cli": {
      project,
      entry: workspaceEntries("packages/cli", ["test/agent-prompt-export.mts"]),
    },
    // catalog/tsconfig.json maps karst/auth and karst/storage here to typecheck template sources.
    "packages/karst": {
      project: withTooling("src/exports/{auth,storage}.ts"),
      entry: workspaceEntries("packages/karst", ["scripts/*.mjs"]),
    },
  },
  ignore: [
    "docs/**",
    "tools/**",
    "output/**",
    "**/fixtures/**",
    "**/test/differential/**",
    "**/bench/**",
    "**/spike/**",
  ],
  ignoreIssues: Object.fromEntries(
    opaque.map((glob) => [glob, ["exports", "types", "duplicates", "unlisted", "unresolved"]]),
  ),
  // The nested Node worker resolves this specifier through its build aliases.
  ignoreDependencies: ["node-core"],
  ignoreBinaries: ["flock", "mkfifo", "ldd", "rg"],
};
