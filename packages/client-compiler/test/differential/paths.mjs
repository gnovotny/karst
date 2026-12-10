import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PKG = path.resolve(HERE, "../..");
export const REPO = path.resolve(PKG, "../..");
export const FIXTURES = Object.freeze({
  v1: path.join(HERE, "fixture/main.tsx"),
  v2: path.join(HERE, "fixture/main.v2.tsx"),
  v3: path.join(HERE, "fixture/main.v3.tsx"),
});
export const FIXTURE = FIXTURES.v1;
export const DIST = path.join(HERE, "dist");
export const WALKER = path.join(HERE, "walker.mjs");
export const FIXTURE_PATH = "app/main.tsx";
/** A project-built module at `/m/` or a release library module at `/m/r/`. */
export const CLIENT_MODULE_PATH = new RegExp(
  `^/m/(?:r/)?b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js$`,
);
/** An interpreted client data file (a unit or NF record). */
export const CLIENT_DATA_PATH = new RegExp(
  `^/m/b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.json$`,
);
