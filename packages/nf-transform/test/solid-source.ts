import { normalizeSource as normalizeSourceRaw } from "../src/normalize-source";
import {
  normalizeProjectModules as normalizeProjectModulesRaw,
  type NormalizeProjectOptions,
  type ProjectSource,
} from "../src/project";

/**
 * Opt-in ambient import for fixtures whose contract is native Solid behavior,
 * not authored import provenance. Callers that exercise import provenance must
 * pass source unchanged.
 */
export const withSolidCreateSignalImport = (source: string): string => {
  const hasNamed = (name: string): boolean =>
    new RegExp(String.raw`import\s*\{[^}]*\b${name}\b[^}]*\}\s*from\s*["']solid-js["']`).test(
      source,
    );
  const missing: string[] = [];
  if (/createSignal\s*[<(]/.test(source) && !hasNamed("createSignal")) missing.push("createSignal");
  if (
    /createMemo\s*[<(]/.test(source) &&
    !hasNamed("createMemo") &&
    !/from\s*["']solid-js["']/.test(source)
  ) {
    missing.push("createMemo");
  }
  if (missing.length === 0) return source;
  return `import { ${missing.join(", ")} } from "solid-js";\n${source}`;
};

export const normalizeSource = (
  source: string,
  ...rest: Parameters<typeof normalizeSourceRaw> extends [unknown, ...infer Tail] ? Tail : never
) => normalizeSourceRaw(source, ...rest);

export const normalizeProjectModules = (source: ProjectSource, options: NormalizeProjectOptions) =>
  normalizeProjectModulesRaw(source, options);
