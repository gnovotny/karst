import { canonicalBytewiseCompare } from "@karst/crypto";
import type { ServerModuleReloadFactsV1 } from "./artifact.js";

/**
 * Validate decoded server module re-import facts against their artifact's server modules and
 * return a frozen copy: a row per authored module only (never a `__karst/` path), closed row
 * fields, and sorted unique imports that name rows. Throws a TypeError.
 */
export function admitServerModuleFactsV1(
  value: unknown,
  modules: Readonly<Record<string, string>> | undefined,
  label: string,
): Readonly<Record<string, ServerModuleReloadFactsV1>> {
  const fail = (detail: string): never => {
    throw new TypeError(`${label} ${detail}`);
  };
  if (typeof value !== "object" || value === null || Array.isArray(value) || modules === undefined)
    fail("must be an object beside serverModules");
  const rows = value as Record<string, unknown>;
  const admitted: Record<string, ServerModuleReloadFactsV1> = {};
  for (const path of Object.keys(rows).sort(canonicalBytewiseCompare)) {
    if (!Object.hasOwn(modules!, path) || path.startsWith("__karst/"))
      fail(`names a path that is not an authored server module: ${path}`);
    const row = rows[path];
    if (
      typeof row !== "object" ||
      row === null ||
      Object.keys(row).sort(canonicalBytewiseCompare).join(",") !==
        "foreignWrites,imports,loadEffects,topLevelState"
    )
      fail(`row ${path} has an invalid field set`);
    const { foreignWrites, imports, loadEffects, topLevelState } = row as Record<string, unknown>;
    if (
      !Array.isArray(imports) ||
      imports.some(
        (target, index) =>
          typeof target !== "string" ||
          !Object.hasOwn(rows, target) ||
          (index > 0 && canonicalBytewiseCompare(imports[index - 1] as string, target) >= 0),
      ) ||
      typeof loadEffects !== "boolean" ||
      typeof topLevelState !== "boolean" ||
      typeof foreignWrites !== "boolean"
    )
      fail(`row ${path} is malformed`);
    admitted[path] = Object.freeze({
      imports: Object.freeze([...(imports as string[])]),
      loadEffects: loadEffects as boolean,
      topLevelState: topLevelState as boolean,
      foreignWrites: foreignWrites as boolean,
    });
  }
  return Object.freeze(admitted);
}
