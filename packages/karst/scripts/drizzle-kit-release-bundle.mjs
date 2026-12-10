import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";

const PLATFORM_IMPORTS = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

const PINNED_KIT_API_SHA256 = "05ad12a428d60c963cd5c1156438073c28bcc5b04512939f3d242d0372fc4baa";
const PINNED_REMOVED_REGION_COUNT = 476;
const PINNED_REMOVED_REGION_NAMES_SHA256 =
  "8ba06dae76f458b079f63a6639dbce9d071496b61f63acabad92ac5fbda33835";
const FORBIDDEN_DIALECT =
  /(?:^|[/@_-])(?:cockroach|duckdb|libsql|mssql|mysql|singlestore|sqlite|turso)(?:[/@_.-]|$)/iu;
const FORBIDDEN_ORM_IMPORT =
  /from "drizzle-orm\/(?:cockroach|mssql|mysql|singlestore|sqlite)(?:-core)?";/u;
/**
 * Packages the API bundle carries only for database connections, push, and Studio: the AWS
 * Data API, MySQL, Turso and HTTP/WebSocket server stacks.
 */
const CONNECTION_PACKAGE =
  /^\.\.\/node_modules\/\.pnpm\/(?:@aws-sdk\+|@aws\+|@smithy\+|aws-ssl-profiles@|bufferutil@|data-uri-to-buffer@|denque@|fast-xml-parser@|fetch-blob@|formdata-polyfill@|generate-function@|@hono\+|hono@|iconv-lite@|is-property@|long@|lru-cache@|lru\.min@|mysql2@|named-placeholders@|node-fetch@|node-gyp-build@|safer-buffer@|seq-queue@|sqlstring@|tslib@|@tursodatabase\+|utf-8-validate@|web-streams-polyfill@|ws@)/u;
const API_TAIL =
  "//#endregion\nexport { generateDrizzleJson, generateMigration, pushSchema, reconstruct, startStudioServer, up };";

const PINNED_KIT_SQLITE_PAYLOAD_SHA256 =
  "f4118db479ec8765090acd0b74a0c9fd1c28bc737f34a04914022f3be551e5ad";
const PINNED_SQLITE_REMOVED_REGION_COUNT = 488;
const PINNED_SQLITE_REMOVED_REGION_NAMES_SHA256 =
  "a9a047a3108c14f1dc67f645b9b12276bd4434b4d6f29a2d9c29476fa0a3bcb2";
const SQLITE_FORBIDDEN_DIALECT =
  /(?:^|[/@_-])(?:cockroach|duckdb|libsql|mssql|mysql|postgres|singlestore|turso)(?:[/@_.-]|$)/iu;
const SQLITE_FORBIDDEN_ORM_IMPORT =
  /^import .*"drizzle-orm\/(?:cockroach|mssql|mysql|pg|singlestore)-core";$/u;
const SQLITE_PAYLOAD_TAIL =
  "//#endregion\nexport { generateDrizzleJson, generateMigration, pushSchema, startStudioServer, updateToV7 as up };";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function packageName(specifier) {
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}

/**
 * Kit 1.0.0-rc.5 emits the PostgreSQL snapshot module (`init_snapshot$2`) inside this region,
 * which a name test would drop as MySQL. The region stays whole; its MySQL code is never called.
 */
const KEPT_REGION = "src/dialects/mysql/ddl.ts";

function removeKitRegion(name) {
  if (name === KEPT_REGION) return false;
  return (
    FORBIDDEN_DIALECT.test(name) ||
    CONNECTION_PACKAGE.test(name) ||
    name === "src/cli/connections.ts" ||
    /^src\/cli\/commands\/(?:pull|push|studio)-?(?:postgres)?\.ts$/u.test(name)
  );
}

function removeKitSqliteRegion(name) {
  return (
    SQLITE_FORBIDDEN_DIALECT.test(name) ||
    CONNECTION_PACKAGE.test(name) ||
    name === "src/cli/connections.ts" ||
    name === "src/cli/commands/pull-common.ts" ||
    name === "src/cli/commands/studio.ts" ||
    name === "src/dialects/sqlite/introspect.ts" ||
    name === "src/dialects/sqlite/typescript.ts" ||
    /^src\/cli\/commands\/(?:pull|push)-sqlite\.ts$/u.test(name)
  );
}

function withoutUnselectedRegions(source, { removeRegion, count, digest, label }) {
  const removed = [];
  const frames = [{ name: undefined, lines: [] }];
  for (const line of source.split(/(?<=\n)/u)) {
    const start = /^\/\/#region ([^\n]+)\n?$/u.exec(line);
    if (start !== null) {
      frames.push({ name: start[1], lines: [line] });
      continue;
    }
    if (/^\/\/#endregion\n?$/u.test(line)) {
      if (frames.length === 1)
        throw new TypeError("exact Drizzle Kit API has an unmatched region end");
      const frame = frames.pop();
      frame.lines.push(line);
      if (removeRegion(frame.name)) removed.push(frame.name);
      else frames.at(-1).lines.push(...frame.lines);
      continue;
    }
    frames.at(-1).lines.push(line);
  }
  if (frames.length !== 1) {
    throw new TypeError(`exact Drizzle Kit API has an unclosed region ${frames.at(-1).name}`);
  }
  const regionDigest = sha256(removed.slice().sort().join("\n"));
  if (removed.length !== count || regionDigest !== digest) {
    throw new TypeError(
      `exact Drizzle Kit ${label} region roster drifted: ${removed.length}/${regionDigest}`,
    );
  }
  return frames[0].lines.join("");
}

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + 1) >= 0) {
    throw new TypeError(`exact Drizzle Kit transform lost ${label}`);
  }
  return source.replace(before, after);
}

/**
 * Derive the two in-memory Kit operations Karst uses, generateDrizzleJson and
 * generateMigration, from the exact pinned upstream `drizzle-kit/api-postgres` bundle. The
 * PostgreSQL serializer and diff remain intact; every other dialect, database connection
 * driver, push, pull and Studio stays outside this build. Structural hashes make an upstream
 * layout change fail at build time. The shared dialect helpers keep their non-PostgreSQL
 * branches (for example `extractMysqlExisting`); those branches name removed imports and throw
 * a ReferenceError if anything ever reaches them.
 */
export function postgresOnlyDrizzleKitApiSource(source) {
  if (sha256(source) !== PINNED_KIT_API_SHA256) {
    throw new TypeError("exact Drizzle Kit API bytes drifted from the PostgreSQL transform pin");
  }
  let selected = withoutUnselectedRegions(source, {
    removeRegion: removeKitRegion,
    count: PINNED_REMOVED_REGION_COUNT,
    digest: PINNED_REMOVED_REGION_NAMES_SHA256,
    label: "PostgreSQL",
  })
    .split("\n")
    .filter((line) => !FORBIDDEN_ORM_IMPORT.test(line))
    .join("\n");
  selected = replaceOnce(
    selected,
    "\tinit_snapshot$5();\n\tinit_snapshot$4();\n\tinit_snapshot$3();\n\tinit_snapshot$2();\n\tinit_snapshot$1();\n\tinit_snapshot();",
    "\tinit_snapshot$2();",
    "PostgreSQL snapshot initializer",
  );
  const push = selected.indexOf("const pushSchema = async");
  const up = selected.indexOf("const up = (it) => {");
  const reconstruct = selected.indexOf("const reconstruct = async");
  const tail = selected.indexOf(API_TAIL);
  if (
    push < 0 ||
    up < push ||
    reconstruct < up ||
    tail < reconstruct ||
    selected.indexOf(API_TAIL, tail + 1) >= 0
  ) {
    throw new TypeError("exact Drizzle Kit PostgreSQL transform lost the public API exports");
  }
  // pushSchema and startStudioServer follow the two selected operations in the API region. Kit's
  // `up` precedes `reconstruct`, and generateMigration calls it to normalize its inputs.
  return `${selected.slice(0, push)}${selected.slice(up, reconstruct)}//#endregion\nexport { generateDrizzleJson, generateMigration };${selected.slice(
    tail + API_TAIL.length,
  )}`;
}

/**
 * The same for `drizzle-kit/payload/sqlite`, which Kit publishes for its own use. Only its SQLite
 * serializer and diff stay. Every other dialect's snapshot module goes, and the shared helpers that
 * name them throw a ReferenceError if anything reaches them, as above.
 */
export function sqliteOnlyDrizzleKitPayloadSource(source) {
  if (sha256(source) !== PINNED_KIT_SQLITE_PAYLOAD_SHA256) {
    throw new TypeError("exact Drizzle Kit payload bytes drifted from the SQLite transform pin");
  }
  let selected = withoutUnselectedRegions(source, {
    removeRegion: removeKitSqliteRegion,
    count: PINNED_SQLITE_REMOVED_REGION_COUNT,
    digest: PINNED_SQLITE_REMOVED_REGION_NAMES_SHA256,
    label: "SQLite",
  })
    .split("\n")
    .filter((line) => !SQLITE_FORBIDDEN_ORM_IMPORT.test(line))
    .join("\n");
  selected = replaceOnce(
    selected,
    "\tinit_snapshot$4();\n\tinit_snapshot$3();\n\tinit_snapshot$2();\n\tinit_snapshot$1();\n\tinit_snapshot();\n\tinit_snapshot$5();",
    "\tinit_snapshot$5();",
    "SQLite snapshot initializer",
  );
  const push = selected.indexOf("const pushSchema = async");
  const tail = selected.indexOf(SQLITE_PAYLOAD_TAIL);
  if (push < 0 || tail < push || selected.indexOf(SQLITE_PAYLOAD_TAIL, tail + 1) >= 0) {
    throw new TypeError("exact Drizzle Kit SQLite transform lost the payload exports");
  }
  // pushSchema and startStudioServer follow the two selected operations in the payload region.
  return `${selected.slice(0, push)}//#endregion\nexport { generateDrizzleJson, generateMigration };${selected.slice(
    tail + SQLITE_PAYLOAD_TAIL.length,
  )}`;
}

function kitExportFile(kitRoot, manifest, exportKey) {
  const importTarget = manifest.exports?.[exportKey]?.import?.default;
  if (typeof importTarget !== "string" || !importTarget.startsWith("./")) {
    throw new TypeError(`exact Drizzle Kit package has no ESM ${exportKey} export`);
  }
  const file = resolve(kitRoot, importTarget);
  if (!file.startsWith(`${resolve(kitRoot)}${sep}`)) {
    throw new TypeError(`exact Drizzle Kit ESM ${exportKey} export escapes its package root`);
  }
  return file;
}

/** Bundle each exact single-dialect in-memory Kit module into Karst. */
export function drizzleKitReleaseBundlePlugin({ kitRoot, externalPackageNames }) {
  const requireFromKit = createRequire(join(kitRoot, "package.json"));
  const manifest = JSON.parse(readFileSync(join(kitRoot, "package.json"), "utf8"));
  const kitApi = kitExportFile(kitRoot, manifest, "./api-postgres");
  const kitSqlite = kitExportFile(kitRoot, manifest, "./payload/sqlite");
  const selected = new Map([
    [kitApi, postgresOnlyDrizzleKitApiSource],
    [kitSqlite, sqliteOnlyDrizzleKitPayloadSource],
  ]);
  const external = new Set(externalPackageNames);
  return {
    name: "karst-release-drizzle-kit",
    setup(api) {
      api.onResolve({ filter: /^drizzle-kit\/api-postgres$/ }, () => ({ path: kitApi }));
      api.onResolve({ filter: /^drizzle-kit\/payload\/sqlite$/ }, () => ({ path: kitSqlite }));
      api.onLoad({ filter: /\/(?:api-postgres|payload-sqlite)\.mjs$/ }, (args) => {
        const transform = selected.get(args.path);
        if (transform === undefined) return undefined;
        return {
          contents: transform(readFileSync(args.path, "utf8")),
          loader: "js",
          resolveDir: dirname(args.path),
        };
      });
      api.onResolve({ filter: /^[^./]/ }, (args) => {
        if (!selected.has(args.importer)) return undefined;
        const name = packageName(args.path);
        if (PLATFORM_IMPORTS.has(args.path) || external.has(name)) {
          return { path: args.path, external: true };
        }
        return { path: requireFromKit.resolve(args.path) };
      });
    },
  };
}
