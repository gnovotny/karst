import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import * as ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

const fixture = fileURLToPath(new URL("./collection-types/fixture.ts", import.meta.url));
const blobFixture = fileURLToPath(new URL("./collection-types/blob-enabled.ts", import.meta.url));
const project = path.resolve(path.dirname(fixture), "../../tsconfig.json");
const source = readFileSync(fixture, "utf8");
const config = ts.readConfigFile(project, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(project));
const markerLines = source
  .split("\n")
  .flatMap((line, index) => (line.includes("@ts-expect-error") ? [index + 2] : []));

const options = { ...parsed.options, incremental: false };
const baseHost = ts.createCompilerHost(options);
const packageDir = path.dirname(project) + path.sep;
// Every case text is a different root file over the same unchanged sources and libraries (750
// files), so the programs share their parsed and bound source files and module resolutions.
const sourceFiles = new Map<string, ts.SourceFile | undefined>();
let previous: ts.Program | undefined;

function check(text: string, filename = fixture): readonly ts.Diagnostic[] {
  const host: ts.CompilerHost = {
    ...baseHost,
    fileExists: (name) => path.resolve(name) === filename || baseHost.fileExists(name),
    readFile: (name) => (path.resolve(name) === filename ? text : baseHost.readFile(name)),
    getSourceFile: (name, languageVersion, onError) => {
      if (path.resolve(name) === filename) return ts.createSourceFile(name, text, languageVersion);
      if (!sourceFiles.has(name))
        sourceFiles.set(name, baseHost.getSourceFile(name, languageVersion, onError));
      return sourceFiles.get(name);
    },
  };
  const program = ts.createProgram([filename], options, host, previous);
  previous = program;
  // Semantic diagnostics cover this package's files: the case text and the db sources that read
  // its registry augmentation. Other packages' sources (nf-core, atlas, crypto) cannot name the
  // registry, which only db declares, and `pnpm typecheck` checks them; libraries are skipLibCheck.
  const ownFiles = program
    .getSourceFiles()
    .filter(
      (file) => file.fileName.startsWith(packageDir) && !file.fileName.includes("/node_modules/"),
    );
  return [
    ...program.getOptionsDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...ownFiles.flatMap((file) => program.getSemanticDiagnostics(file)),
  ];
}

describe("generated collection type contract", () => {
  it("retains each collection's create fields for a selected collection-name union", () => {
    const text = `
      import { create } from "../../src/index";
      declare global {
        interface KarstCollectionRegistry {
          room: {
            locationId: { type: "text"; required: true };
            name: { type: "text"; required: true };
            capacity: { type: "number"; required: true; default: 1 };
          };
          equipment: {
            locationId: { type: "text"; required: true };
            name: { type: "text"; required: true };
            available: { type: "number"; required: true; default: 1 };
          };
        }
      }
      // The rejected batch26 saveResource expression, with its exact resolved facts.
      async function saveResource(kind: string, name: string, locationId: string, quantity: number) {
        const collection = kind === "room" ? "room" : "equipment";
        await create({ collection, data: kind === "room" ? { name: name.trim(), locationId, capacity: quantity } : { name: name.trim(), locationId, available: quantity } });
      }
      // @ts-expect-error a literal collection still rejects another collection's fields
      create({ collection: "room", data: { name: "Room", locationId: "id", available: 1 } });
      // @ts-expect-error required fields remain required
      create({ collection: "room", data: { capacity: 1 } });
      // @ts-expect-error branch-specific fields retain their value types
      create({ collection: "equipment", data: { name: "Pool", locationId: "id", available: "1" } });
      // @ts-expect-error unions do not permit arbitrary fields
      create({ collection: Math.random() ? "room" : "equipment", data: { name: "Resource", locationId: "id", unknown: 1 } });
    `;
    expect(check(text).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual(
      [],
    );
    const errors = check(text.replaceAll("@ts-expect-error", "invalid-create-control")).filter(
      (d) => d.file?.fileName === fixture,
    );
    const lines = new Set(
      errors.map((d) => d.file!.getLineAndCharacterOfPosition(d.start ?? 0).line + 1),
    );
    const invalidLines = text
      .split("\n")
      .flatMap((line, index) => (line.includes("@ts-expect-error") ? [index + 2] : []));
    for (const line of invalidLines)
      expect(lines.has(line), `expected type error at create fixture line ${line}`).toBe(true);
  }, 120_000);

  it("types JSON literal defaults and omission of a defaulted required field", () => {
    const text = `
      import { collection, create } from "../../src/index";
      declare global {
        interface KarstCollectionRegistry {
          orders: {
            lines: { type: "json"; required: true; default: readonly [] };
            metadata: { type: "json"; default: null };
          };
        }
      }
      collection("orders", {
        lines: { type: "json", required: true, default: [] },
        metadata: { type: "json", default: { nested: [null, false, "", 1] } },
      });
      collection("orders", { metadata: { type: "json", default: null } });
      create({ collection: "orders", data: {} });
      // @ts-expect-error required JSON cannot default to SQL NULL
      collection("orders", { lines: { type: "json", required: true, default: null } });
      // @ts-expect-error JSON defaults cannot silently omit nested undefined
      collection("orders", { lines: { type: "json", default: { missing: undefined } } });
      // @ts-expect-error Date is not a JSON document default
      collection("orders", { lines: { type: "json", default: new Date(0) } });
      // @ts-expect-error functions are not JSON document defaults
      collection("orders", { lines: { type: "json", default: () => [] } });
    `;
    expect(check(text).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual(
      [],
    );
    const errors = check(text.replaceAll("@ts-expect-error", "invalid-default-control")).filter(
      (d) => d.file?.fileName === fixture,
    );
    const lines = new Set(
      errors.map((d) => d.file!.getLineAndCharacterOfPosition(d.start ?? 0).line + 1),
    );
    const invalidLines = text
      .split("\n")
      .flatMap((line, index) => (line.includes("@ts-expect-error") ? [index + 2] : []));
    for (const line of invalidLines)
      expect(lines.has(line), `expected type error at default fixture line ${line}`).toBe(true);
  }, 120_000);

  it("accepts recursive declarations, precise selections, native inference and all ordinary operations", () => {
    const diagnostics = check(source);
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual(
      [],
    );
  }, 120_000);

  it("rejects every marked invalid use without a broad fallback overload", () => {
    const unguarded = source.replaceAll("@ts-expect-error", "type-error-control");
    const diagnostics = check(unguarded).filter((d) => d.file?.fileName === fixture);
    const lines = new Set(
      diagnostics.map((d) => d.file!.getLineAndCharacterOfPosition(d.start ?? 0).line + 1),
    );
    expect(markerLines.length).toBeGreaterThan(20);
    for (const line of markerLines)
      expect(lines.has(line), `expected type error at fixture line ${line}`).toBe(true);
  }, 120_000);

  it("enables blob only through generated capability facts", () => {
    const enabled = `
      import { collection, create, find } from "../../src/index";
      declare global {
        interface KarstCollectionCapabilities { blob: true }
        interface KarstCollectionRegistry {
          files: { attachment: { type: "blob" } };
        }
      }
      collection("files", { attachment: { type: "blob" } });
      // @ts-expect-error blob defaults have no canonical literal form
      collection("files", { attachment: { type: "blob", default: { ref: "sha256:abc" } } });
      create({ collection: "files", data: { attachment: { ref: "sha256:abc" } } });
      find({ collection: "files", where: { attachment: { exists: true } } });
      // @ts-expect-error opaque blobs cannot be compared through ordinary filters
      find({ collection: "files", where: { attachment: { equals: { ref: "sha256:abc" } } } });
      // @ts-expect-error a blob takes no bare value
      find({ collection: "files", where: { attachment: null } });
    `;
    expect(
      check(enabled, blobFixture).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    ).toEqual([]);
  }, 120_000);
});
