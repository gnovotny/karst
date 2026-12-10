import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode, encodeToString, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { printProject } from "../../nf-transform/src/print-project";
import { normalizeProjectModules } from "@karst/nf-transform/project";
import { describe, expect, test } from "vitest";
import {
  checkResolvedTier0,
  deriveProject,
  resolveComponentTag,
  unresolvedElementTagDiagnostic,
} from "../src/project-derive";
import { SolidCatalogSurface } from "../src/solid-catalog-surface";
import { TSRS_EXECUTABLE } from "../../ts-checker/test/installed-checker-fixture";

const specifier = "@kobalte/core/button";
const source = `import { Button, type ButtonRootProps } from "@kobalte/core/button";
export function SaveButton(props: ButtonRootProps) { return <Button {...props} />; }
`;
const options = {
  admitsVehicleSpecifier: (name: string) => name === specifier,
  authorImportableMembership: new Map([[specifier, new Set(["Button"])]]),
};

describe("whole-props installed declaration authority", () => {
  test("mixed and aliased imports survive wire and canonical print", async () => {
    for (const text of [
      source,
      source
        .replace("type ButtonRootProps }", "type ButtonRootProps as Props }")
        .replace("props: ButtonRootProps", "props: Props"),
      source.replace("props: ButtonRootProps", "props: { disabled?: boolean }"),
    ]) {
      const normalized = await normalizeProjectModules([{ path: "app/main.tsx", source: text }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...options,
      });
      const decoded = decode(encodeToString(normalized.files[0]!.nf));
      expect(decoded).toEqual(normalized.files[0]!.nf);
      const printed = printProject(normalized);
      expect(printed[0]!.text).toContain("type ButtonRootProps");
      const roundTrip = await normalizeProjectModules(
        printed.map(({ path, text }) => ({ path, source: text })),
        { catalogRecords: NO_CATALOG_RECORDS_V1, ...options },
      );
      expect(roundTrip.files[0]!.nf.id).toBe(decoded.id);
    }
  });

  test("installed value heads resolve beside the selected catalog without inventing catalog membership", async () => {
    const surface = SolidCatalogSurface.open();
    for (const text of [
      source,
      source.replace("{ Button,", "{ Button as Save,").replace("<Button", "<Save"),
    ]) {
      const project = await deriveProject([{ path: "app/main.tsx", source: text }]);
      const name = text.includes("Button as Save") ? "Save" : "Button";
      const resolved = resolveComponentTag(project, "app/main.tsx", name, surface);
      expect(resolved).toEqual({ kind: "installed-component" });
      expect(checkResolvedTier0(resolved, name)).toEqual({ ok: true });
      expect(unresolvedElementTagDiagnostic(project, surface)).toBeNull();
      const forged = {
        ...project,
        files: project.files.map((file) => ({
          ...file,
          imports: file.imports.map((binding) => ({ ...binding, specifier: "unselected-package" })),
        })),
      };
      expect(resolveComponentTag(forged, "app/main.tsx", name, surface)).toEqual({
        kind: "unknown",
      });
    }
  });

  test("The checker accepts wrappers and rejects invalid installed contracts", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-whole-props-"));
    const repo = join(import.meta.dirname, "../../..");
    const solid = realpathSync(join(repo, "packages/karst/node_modules/solid-js"));
    const web = realpathSync(join(repo, "packages/catalog/node_modules/@solidjs/web"));
    const kobalte = realpathSync(join(repo, "packages/catalog/node_modules/@kobalte/core"));
    try {
      mkdirSync(join(root, "node_modules/@kobalte"), { recursive: true });
      mkdirSync(join(root, "node_modules/@solidjs"), { recursive: true });
      symlinkSync(solid, join(root, "node_modules/solid-js"));
      symlinkSync(web, join(root, "node_modules/@solidjs/web"));
      symlinkSync(kobalte, join(root, "node_modules/@kobalte/core"));
      writeFileSync(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            jsx: "react-jsx",
            jsxImportSource: "@solidjs/web",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            types: [],
            paths: {
              "solid-js": [join(solid, "types/index.d.ts")],
              "solid-js/*": [join(solid, "types/*.d.ts")],
              "@solidjs/web": [join(web, "types/index.d.ts")],
              "@solidjs/web/jsx-runtime": [join(web, "types/jsx.d.ts")],
            },
          },
          include: ["*.tsx"],
        }),
      );
      const files = {
        "valid.tsx":
          source +
          "const view = <SaveButton disabled={true} ref={(el: HTMLElement) => el.focus()} />;",
        "alias.tsx": source
          .replace("type ButtonRootProps }", "type ButtonRootProps as Props }")
          .replace("props: ButtonRootProps", "props: Props"),
        "unused.tsx": source.replace("props: ButtonRootProps", "props: { disabled?: boolean }"),
        "missing.tsx": source.replaceAll("ButtonRootProps", "MissingProps"),
        "invalid.tsx": source + 'const bad = <SaveButton disabled="wrong" />;',
        "runtime-type.tsx": source + "console.log(ButtonRootProps);",
        "unavailable.tsx": source.replace(specifier, "@unavailable/button"),
      };
      for (const [path, text] of Object.entries(files)) {
        // No rejected property is hidden by a fabricated empty contract before the checker sees it.
        if (path !== "runtime-type.tsx")
          await deriveProject([{ path: `app/${path}`, source: text }]);
        writeFileSync(join(root, path), text);
      }
      const result = spawnSync(TSRS_EXECUTABLE, ["-p", root, "--pretty", "false"], {
        cwd: root,
        encoding: "utf8",
        timeout: 60_000,
      });
      const output = result.stdout + result.stderr;
      expect(result.error).toBeUndefined();
      expect(result.status, output).toBe(2);
      for (const [file, code] of [
        ["missing", 2305],
        ["invalid", 2322],
        ["runtime-type", 2693],
        ["unavailable", 2307],
      ]) {
        expect(output).toMatch(new RegExp(`${file}\\.tsx.*TS${code}`));
      }
      expect(output.match(/error TS\d+:/g), output).toHaveLength(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});
