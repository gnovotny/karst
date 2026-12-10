import { readFileSync } from "node:fs";
import {
  canonicalSourceChangeV1,
  encodeSourceChangeV1,
  type SourceChangeV1,
} from "@karst/authoring";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { describe, expect, test } from "vitest";

import { PATCH_ENVELOPE_TOKENS_V1 } from "../src/agent-protocol-patch";
import {
  SOURCE_EDIT_REQUEST_SCHEMA_V1,
  SOURCE_EDIT_TOOL_SPECS_V1,
} from "../src/agent-protocol-source-edit";
import { AUTHORING_MATCH_INPUTS_V2 } from "../src/authoring-results-v2";
import { AUTHORING_MATCH_INPUTS_V3, ownAuthoringDiagnosticV3 } from "../src/authoring-results-v3";
import type { PatchAcceptedSourceFileV1 } from "../src/patch-envelope-v1";
import {
  parseSourceEditRequestV1,
  prepareParsedSourceEditChangeV1,
  replacementSkipNoticesV1,
  SOURCE_EDIT_LIMITS_V1,
  type SourceEditMatchContextV1,
  type SourceEditRequestV1,
} from "../src/source-edit-v1";
import { sourceTargetToolSpecsV1 } from "../src/source-target-tools";
import { SOURCE_EDIT_ADAPTER_V1 } from "../src/source-format-adapters";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const HASH = `b3:${"1".repeat(32)}` as const;

const accepted = (
  path: string,
  source: string,
  contentHash: `b3:${string}` = HASH,
): PatchAcceptedSourceFileV1 => Object.freeze({ path, source, contentHash });

async function prepare(
  request: unknown,
  files: readonly PatchAcceptedSourceFileV1[] = [],
  matchInputs = AUTHORING_MATCH_INPUTS_V2,
) {
  const parsed = parseSourceEditRequestV1(request);
  if (!parsed.ok) return parsed;
  return prepareParsedSourceEditChangeV1(parsed.value, files, matchInputs);
}

async function refusalCode(
  request: unknown,
  files: readonly PatchAcceptedSourceFileV1[] = [],
): Promise<string> {
  const result = await prepare(request, files);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("fixture unexpectedly prepared");
  return result.diagnostics[0].code;
}

function envelopeTokensIn(value: SourceChangeV1): readonly string[] {
  const encoded = Buffer.from(encodeSourceChangeV1(value)).toString("latin1");
  return [
    PATCH_ENVELOPE_TOKENS_V1.begin,
    PATCH_ENVELOPE_TOKENS_V1.end,
    PATCH_ENVELOPE_TOKENS_V1.addFile,
    PATCH_ENVELOPE_TOKENS_V1.updateFile,
    PATCH_ENVELOPE_TOKENS_V1.deleteFile,
  ].filter((token) => encoded.includes(token));
}

describe("source-edit request grammar", () => {
  test("rejects extra keys, unknown kinds, and empty collections", async () => {
    expect(
      await refusalCode({ files: [{ kind: "write", path: "src/a.ts", source: "" }], extra: true }),
    ).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    expect(
      await refusalCode({
        files: [{ kind: "write", path: "src/a.ts", source: "", extra: 1 }],
      }),
    ).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    expect(
      await refusalCode({
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "a", newText: "b", extra: 1 }],
          },
        ],
      }),
    ).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    expect(await refusalCode({ files: [{ kind: "rename", path: "src/a.ts" }] })).toBe(
      "KST_SOURCE_EDIT_REQUEST_INVALID",
    );
    expect(await refusalCode({ files: [] })).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    expect(
      await refusalCode({
        files: [{ kind: "replace", path: "src/a.ts", replacements: [] }],
      }),
    ).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    expect(
      await refusalCode({
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "", newText: "a" }] },
        ],
      }),
    ).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    const result = parseSourceEditRequestV1({ files: [{ kind: "delete" }] });
    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "syntax" },
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "request-shape" } },
        },
      ],
    });
  });

  test("accepts only write, replace, and delete members and refuses the retired create and update arms", () => {
    const arms = (
      SOURCE_EDIT_REQUEST_SCHEMA_V1.properties.files.items.oneOf as readonly {
        readonly properties: { readonly kind: { readonly const: string } };
        readonly required: readonly string[];
      }[]
    ).map((arm) => [arm.properties.kind.const, arm.required]);
    expect(arms).toEqual([
      ["write", ["kind", "path", "source"]],
      ["replace", ["kind", "path", "replacements"]],
      ["delete", ["kind", "path"]],
    ]);
    for (const retired of [
      { kind: "create", path: "src/a.ts", source: "" },
      { kind: "update", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
    ]) {
      expect(parseSourceEditRequestV1({ files: [retired] })).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_SOURCE_EDIT_REQUEST_INVALID",
            repair: { params: { reason: "request-shape", field: "kind", index: 0 } },
          },
        ],
      });
    }
    // Each arm keeps its own closed fields; a write does not take replacements.
    expect(
      parseSourceEditRequestV1({
        files: [{ kind: "write", path: "src/a.ts", replacements: [] }],
      }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }] });
    expect(
      parseSourceEditRequestV1({ files: [{ kind: "replace", path: "src/a.ts", source: "" }] }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }] });
  });

  test("rejects unpaired surrogates before UTF-8 accounting", async () => {
    const result = parseSourceEditRequestV1({
      files: [{ kind: "write", path: "src/a.ts", source: "\ud800" }],
    });
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "unpaired-surrogate", field: "source" } },
        },
      ],
    });
  });

  // Sweep8 20261129T101713804Z-44d6bd hand-written.tool-library.1 frame 4991: a newText holding
  // U+0000 where the model meant a backslash saved without a diagnostic.
  test("refuses written text holding a control character other than tab, LF and CR", async () => {
    const regex = "!/^\\\\d{4}-\\\\d{2}-\\\\d{2}$/.test(dueDateValue)";
    const file = accepted("src/operations.ts", `if (${regex}) return false;\n`);
    const replace = (newText: string) => ({
      files: [
        { kind: "replace", path: "src/operations.ts", replacements: [{ oldText: regex, newText }] },
      ],
    });
    const nul = await prepare(replace("!/^\u0000d{4}-\u0000d{2}-\u0000d{2}$/.test(dueDateValue)"), [
      file,
    ]);
    expect(nul).toMatchObject({
      ok: false,
      failure: { kind: "syntax" },
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          message:
            "The 1st replacement for src/operations.ts: newText holds U+0000 at line:column 1:4; only tab, line feed and carriage return are allowed. A backslash is \\\\ in JSON.",
          repair: { params: { reason: "control-character", field: "newText", index: 0 } },
        },
      ],
    });
    // A later entry of the same path numbers its replacements after the earlier entry's.
    const second = parseSourceEditRequestV1({
      files: [
        { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
        {
          kind: "replace",
          path: "src/a.ts",
          replacements: [{ oldText: "b", newText: "c\n\u001b[0m" }],
        },
      ],
    });
    if (second.ok) throw new Error("parsed");
    expect(second.diagnostics[0].message).toMatch(
      /^The 2nd replacement for src\/a\.ts: newText holds U\+001B at line:column 2:1;/u,
    );
    const write = parseSourceEditRequestV1({
      files: [{ kind: "write", path: "src/a.ts", source: "const a = 1;\nconst b = '\u007f';\n" }],
    });
    expect(write).toMatchObject({
      ok: false,
      diagnostics: [
        {
          message: expect.stringMatching(
            /^The write of src\/a\.ts: source holds U\+007F at line:column 2:12;/u,
          ),
          repair: { params: { reason: "control-character", field: "source", index: 0 } },
        },
      ],
    });
    // Tab, LF and CR save.
    const saved = await prepare(replace("!/^\\d{4}-\\d{2}-\\d{2}$/\t.test(\r\ndueDateValue)\n"), [
      file,
    ]);
    expect(saved).toMatchObject({ ok: true, value: { kind: "prepared" } });
    const written = await prepare({
      files: [{ kind: "write", path: "src/b.ts", source: "a\tb\r\nc\n" }],
    });
    expect(written).toMatchObject({ ok: true, value: { kind: "prepared" } });
  });

  test("rejects duplicate paths before source matching", async () => {
    expect(
      await refusalCode({
        files: [
          { kind: "write", path: "src/a.ts", source: "one" },
          { kind: "delete", path: "src/a.ts" },
        ],
      }),
    ).toBe("KST_SOURCE_EDIT_REQUEST_INVALID");
    const result = parseSourceEditRequestV1({
      files: [
        { kind: "write", path: "src/a.ts", source: "one" },
        { kind: "delete", path: "src/a.ts" },
      ],
    });
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [{ repair: { params: { reason: "operation-precondition" } } }],
    });
    expect(result).not.toHaveProperty("value");
    expect(
      parseSourceEditRequestV1({
        files: [
          { kind: "write", path: "src/a.ts", source: "one" },
          { kind: "write", path: "src/a.ts", source: "two" },
        ],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ repair: { params: { reason: "operation-precondition", index: 1 } } }],
    });
  });

  test("validates the complete grammar before looking at accepted source", async () => {
    const parsed = parseSourceEditRequestV1({
      files: [
        { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "old", newText: "new" }] },
        { kind: "delete", path: "src/b.ts", extra: true },
      ],
    });
    expect(parsed).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "request-shape" } },
        },
      ],
    });
  });

  test("keeps omitted mode distinct from explicit ordered in canonical intent", () => {
    const files = [{ kind: "write" as const, path: "src/a.ts", source: "export const a = 1;\n" }];
    const omitted = parseSourceEditRequestV1({ files });
    const explicit = parseSourceEditRequestV1({ mode: "ordered", files });
    const explicitReordered = parseSourceEditRequestV1({ files, mode: "ordered" });
    const original = parseSourceEditRequestV1({ files, mode: "original" });
    const originalReordered = parseSourceEditRequestV1({
      mode: "original",
      files: [{ source: "export const a = 1;\n", kind: "write", path: "src/a.ts" }],
    });
    expect(
      omitted.ok && explicit.ok && explicitReordered.ok && original.ok && originalReordered.ok,
    ).toBe(true);
    if (
      !omitted.ok ||
      !explicit.ok ||
      !explicitReordered.ok ||
      !original.ok ||
      !originalReordered.ok
    ) {
      return;
    }
    const omittedBytes = Buffer.from(omitted.value.canonicalIntent).toString("utf8");
    const explicitBytes = Buffer.from(explicit.value.canonicalIntent).toString("utf8");
    expect(omitted.value.mode).toBe("ordered");
    expect(explicit.value.mode).toBe("ordered");
    expect(omittedBytes).not.toBe(explicitBytes);
    expect(omittedBytes).not.toMatch(/"mode"/u);
    expect(explicitBytes).toMatch(/"mode":"ordered"/u);
    expect(explicitBytes).toBe(
      Buffer.from(explicitReordered.value.canonicalIntent).toString("utf8"),
    );
    expect(Buffer.from(originalReordered.value.canonicalIntent).toString("utf8")).toBe(
      Buffer.from(original.value.canonicalIntent).toString("utf8"),
    );
  });
});

describe("source-edit request ownership encoding", () => {
  test("owns an oversized unpaired-surrogate request and refuses it as grammar before resource accounting", () => {
    const value = {
      files: [
        {
          kind: "write",
          path: "src/a.ts",
          source: `${"x".repeat(SOURCE_EDIT_LIMITS_V1.encodedRequestUtf8Bytes)}\ud800`,
        },
      ],
    };
    const owned = SOURCE_EDIT_ADAPTER_V1.ownRequest(value);
    const ownedFile = (owned.files as readonly { readonly source: string }[])[0]!;
    expect(ownedFile.source.endsWith("\ud800")).toBe(true);
    expect(SOURCE_EDIT_ADAPTER_V1.encodeRequest(owned).byteLength).toBeGreaterThan(
      SOURCE_EDIT_LIMITS_V1.encodedRequestUtf8Bytes,
    );
    expect(parseSourceEditRequestV1(owned)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "unpaired-surrogate", field: "source" } },
        },
      ],
    });
    expect(parseSourceEditRequestV1(owned)).not.toMatchObject({
      diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE" }],
    });
  });

  test("owns nested and path unpaired scalars then refuses them as grammar", () => {
    const pathOwned = SOURCE_EDIT_ADAPTER_V1.ownRequest({
      files: [{ kind: "delete", path: "src/\ud800.ts" }],
    });
    expect(pathOwned).toMatchObject({ files: [{ path: "src/\ud800.ts" }] });
    expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(pathOwned)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "unpaired-surrogate", field: "path" } },
        },
      ],
    });
    const replacementOwned = SOURCE_EDIT_ADAPTER_V1.ownRequest({
      files: [
        {
          kind: "replace",
          path: "src/a.ts",
          replacements: [{ oldText: "\udc00", newText: "b" }],
        },
      ],
    });
    expect(SOURCE_EDIT_ADAPTER_V1.encodeRequest(replacementOwned).byteLength).toBeGreaterThan(0);
    expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(replacementOwned)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "unpaired-surrogate", field: "oldText" } },
        },
      ],
    });
    const extraOwned = SOURCE_EDIT_ADAPTER_V1.ownRequest({
      files: [{ kind: "write", path: "src/a.ts", source: "ok", note: "\ud800" }],
    });
    expect((extraOwned.files as readonly Record<string, unknown>[])[0]).toMatchObject({
      note: "\ud800",
    });
    expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(extraOwned)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "request-shape" } },
        },
      ],
    });
  });

  test("preserves exact valid strings, array order, key order, and omitted mode", () => {
    const files = [
      { source: "export const a = 1;\n", kind: "write" as const, path: "src/a.ts" },
      { kind: "delete" as const, path: "src/z.ts" },
    ];
    const omitted = SOURCE_EDIT_ADAPTER_V1.ownRequest({ files });
    const explicit = SOURCE_EDIT_ADAPTER_V1.ownRequest({ mode: "ordered", files });
    const snowman = SOURCE_EDIT_ADAPTER_V1.ownRequest({
      files: [{ kind: "write", path: "src/a.ts", source: "☃\u{1F4A9}\n" }],
    });
    expect(omitted).not.toHaveProperty("mode");
    expect(explicit).toMatchObject({ mode: "ordered" });
    expect(Object.keys(omitted)).toEqual(["files"]);
    expect(Object.keys(explicit)).toEqual(["files", "mode"]);
    expect(
      Array.isArray(omitted.files) &&
        omitted.files.map((file) => {
          if (file === null || typeof file !== "object") throw new Error("owned file");
          return Object.keys(file);
        }),
    ).toEqual([
      ["kind", "path", "source"],
      ["kind", "path"],
    ]);
    expect(
      Array.isArray(omitted.files) &&
        omitted.files.map((file) => {
          if (file === null || typeof file !== "object" || !("path" in file))
            throw new Error("owned path");
          return file.path;
        }),
    ).toEqual(["src/a.ts", "src/z.ts"]);
    expect(snowman).toMatchObject({
      files: [{ kind: "write", path: "src/a.ts", source: "☃\u{1F4A9}\n" }],
    });
    const omittedBytes = Buffer.from(SOURCE_EDIT_ADAPTER_V1.encodeRequest(omitted)).toString(
      "utf8",
    );
    const explicitBytes = Buffer.from(SOURCE_EDIT_ADAPTER_V1.encodeRequest(explicit)).toString(
      "utf8",
    );
    expect(omittedBytes).not.toBe(explicitBytes);
    expect(omittedBytes).not.toMatch(/"mode"/u);
    expect(explicitBytes).toMatch(/"mode":"ordered"/u);
    const unknownKind = SOURCE_EDIT_ADAPTER_V1.ownRequest({
      files: [{ kind: "rename", path: "src/a.ts" }],
    });
    expect(unknownKind).toEqual({ files: [{ kind: "rename", path: "src/a.ts" }] });
    expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(unknownKind)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "request-shape" } },
        },
      ],
    });
  });

  test("owns nested __proto__ keys from ordinary and null-prototype files then refuses them as extra", () => {
    const ordinary = JSON.parse(
      '{"kind":"write","path":"src/a.ts","source":"","constructor":1,"prototype":2,"__proto__":{"polluted":true}}',
    ) as Record<string, unknown>;
    const nullPrototype = Object.assign(Object.create(null), {
      kind: "write",
      path: "src/a.ts",
      source: "",
      constructor: 1,
      prototype: 2,
    }) as Record<string, unknown>;
    Object.defineProperty(nullPrototype, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    expect(Object.hasOwn(ordinary, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(ordinary)).toBe(Object.prototype);
    expect(Object.hasOwn(nullPrototype, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(nullPrototype)).toBeNull();

    for (const file of [ordinary, nullPrototype]) {
      const owned = SOURCE_EDIT_ADAPTER_V1.ownRequest({ files: [file] });
      const ownedFile = (owned.files as readonly Record<string, unknown>[])[0]!;
      expect(Object.getPrototypeOf(ownedFile)).toBe(Object.prototype);
      expect(Object.isFrozen(ownedFile)).toBe(true);
      expect(Object.keys(ownedFile)).toEqual([
        "__proto__",
        "constructor",
        "kind",
        "path",
        "prototype",
        "source",
      ]);
      expect(Object.hasOwn(ownedFile, "__proto__")).toBe(true);
      expect(Object.hasOwn(ownedFile, "constructor")).toBe(true);
      expect(Object.hasOwn(ownedFile, "prototype")).toBe(true);
      expect(ownedFile.__proto__).toEqual({ polluted: true });
      expect(ownedFile.constructor).toBe(1);
      expect(ownedFile.prototype).toBe(2);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      const encoded = Buffer.from(SOURCE_EDIT_ADAPTER_V1.encodeRequest(owned)).toString("utf8");
      expect(encoded).toContain('"__proto__":{"polluted":true}');
      expect(
        Object.hasOwn(
          (JSON.parse(encoded) as { files: Record<string, unknown>[] }).files[0]!,
          "__proto__",
        ),
      ).toBe(true);
      expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(owned)).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_SOURCE_EDIT_REQUEST_INVALID",
            repair: { params: { reason: "request-shape" } },
          },
        ],
      });
    }
  });

  test("owns unpaired values with ordinary and null-prototype own __proto__ without polluting", () => {
    const ordinary = JSON.parse(
      '{"kind":"write","path":"src/a.ts","source":"\\ud800","constructor":1,"__proto__":{"polluted":true}}',
    ) as Record<string, unknown>;
    const nullPrototype = Object.assign(Object.create(null), {
      kind: "write",
      path: "src/a.ts",
      source: "\ud800",
      constructor: 1,
    }) as Record<string, unknown>;
    Object.defineProperty(nullPrototype, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(nullPrototype, "\ud800", {
      value: "key",
      enumerable: true,
      writable: true,
      configurable: true,
    });

    for (const file of [ordinary, nullPrototype]) {
      const owned = SOURCE_EDIT_ADAPTER_V1.ownRequest({ files: [file] });
      const ownedFile = (owned.files as readonly Record<string, unknown>[])[0]!;
      expect(Object.getPrototypeOf(ownedFile)).toBe(Object.prototype);
      expect(ownedFile.source).toBe("\ud800");
      expect(Object.hasOwn(ownedFile, "__proto__")).toBe(true);
      expect(ownedFile.__proto__).toEqual({ polluted: true });
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(owned)).toMatchObject({
        ok: false,
        diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }],
      });
      expect(SOURCE_EDIT_ADAPTER_V1.parseRequest(owned)).not.toMatchObject({
        diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE" }],
      });
    }
    const unpairedKeyOwned = SOURCE_EDIT_ADAPTER_V1.ownRequest({ files: [nullPrototype] });
    const unpairedKeyFile = (unpairedKeyOwned.files as readonly Record<string, unknown>[])[0]!;
    expect(Object.hasOwn(unpairedKeyFile, "\ud800")).toBe(true);
    expect(unpairedKeyFile["\ud800"]).toBe("key");
    expect(Object.getPrototypeOf(Object.prototype)).not.toBe(unpairedKeyFile);
  });
});

describe("source-edit operations and matching", () => {
  test("continues ordered updates across repeated entries with one final source change", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "A", newText: "B" }] },
          { kind: "replace", path: "src/b.ts", replacements: [{ oldText: "x", newText: "y" }] },
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "B", newText: "C" }] },
        ],
      },
      [accepted("src/a.ts", "A"), accepted("src/b.ts", "x")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.addressedPaths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(result.value.delta.operations).toEqual([
      {
        operation: "replace",
        path: "src/a.ts",
        targetSource: "C",
        expectedSourceContentHash: HASH,
      },
      {
        operation: "replace",
        path: "src/b.ts",
        targetSource: "y",
        expectedSourceContentHash: HASH,
      },
    ]);
    expect(result.value.sourceChange.changes).toHaveLength(2);
    expect(result.value.changedUtf8Bytes).toBe(6);
  });

  // Sweep8 20261129T101713804Z-44d6bd default.plant-stock.1 frames 1543, 2002, 2209 and 2414: each
  // refusal named one failure; a zero match was dropped beside a multi-match, and later files were
  // never read.
  test("one refusal names every count failure of the call, in every file, each with its own repair", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "A", newText: "B" }] },
          {
            kind: "replace",
            path: "src/b.ts",
            replacements: [{ oldText: "missing", newText: "y" }],
          },
          { kind: "replace", path: "src/c.ts", replacements: [{ oldText: "x", newText: "y" }] },
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "missing", newText: "C" }],
          },
        ],
      },
      [accepted("src/a.ts", "A"), accepted("src/b.ts", "x"), accepted("src/c.ts", "x x")],
    );
    if (result.ok) throw new Error("prepared");
    expect(result.failure).toMatchObject({ path: "src/b.ts", replacement: 0 });
    expect(
      result.diagnostics.map((row) => {
        const params = row.repair!.params as Record<string, unknown>;
        return [row.code, params.path, params.replacement, params.matches, params.lines];
      }),
    ).toEqual([
      ["KST_REPLACEMENT_MATCH_COUNT_MISMATCH", "src/b.ts", 0, 0, ["1\tx"]],
      ["KST_REPLACEMENT_MATCH_COUNT_MISMATCH", "src/c.ts", 0, 2, undefined],
      ["KST_REPLACEMENT_MATCH_COUNT_MISMATCH", "src/a.ts", 1, 0, undefined],
    ]);
    expect(result.diagnostics.map((row) => row.message)).toEqual([
      "The 1st replacement for src/b.ts: oldText is not in the file. repair.params.lines holds the whole file, numbered. Copy oldText from these lines, leaving out the line number and tab that start each one. Nothing was applied; resend the whole call with all 3 refused replacements fixed.",
      'The 1st replacement for src/c.ts: oldText occurs 2 times in the file, at line:column 1:1, 1:3. Nothing was applied. Resend the whole call with all 3 refused replacements fixed: to change one place, add the same text from its excerpt in repair.params.excerpts to both oldText and newText; to change all 2, add "replaceAll": true, "expectedMatches": 2. Check: only the refused replacements change.',
      // The 1st replacement of src/a.ts changed other text: this one was never in the file.
      "The 2nd replacement for src/a.ts: oldText is not in the file. Read it with source_read and copy oldText from it. Nothing was applied; resend the whole call with all 3 refused replacements fixed.",
    ]);
    expect(result).not.toHaveProperty("value");
  });

  // Sweep8 20261129T101713804Z-44d6bd default.plant-stock.1 frames 2209 and 2414: the refusal named
  // one file's count, and the model set it on every file with the same oldText.
  test("a refused replacement whose oldText another file's replacement shares says to leave that one", async () => {
    const field = '{ name: "potSize", label: "Pot size" }, ';
    const call = (index: number, other: number) => ({
      files: [
        {
          kind: "replace",
          path: "src/routes/index.tsx",
          replacements: [{ oldText: field, newText: "", replaceAll: true, expectedMatches: index }],
        },
        {
          kind: "replace",
          path: "src/routes/plants/[id].tsx",
          replacements: [{ oldText: field, newText: "", replaceAll: true, expectedMatches: other }],
        },
      ],
    });
    const files = [
      accepted("src/routes/index.tsx", `<A fields={[${field}]} />\n<B fields={[${field}]} />\n`),
      accepted("src/routes/plants/[id].tsx", `<A fields={[${field}]} />\n`),
    ];
    const one = await prepare(call(2, 2), files);
    if (one.ok) throw new Error("prepared");
    expect(one.diagnostics.map((row) => row.message)).toEqual([
      'The 1st replacement for src/routes/plants/[id].tsx: oldText occurs once in the file, not 2, at line:column 1:13. Nothing was applied. Resend the whole call with this replacement fixed: set "expectedMatches": 1. Check: only this replacement changes. expectedMatches counts only this file; leave its replacement in src/routes/index.tsx as it is.',
    ]);
    expect(one.diagnostics[0].repair!.params).toMatchObject({
      sameOldText: "src/routes/index.tsx",
    });
    // The plant-stock shape: 2 matches where 1 was expected; the sentence fits beside them.
    const two = await prepare(call(1, 1), [
      accepted("src/routes/index.tsx", `<A fields={[${field}]} />\n<B fields={[${field}]} />\n`),
      accepted("src/routes/plants/[id].tsx", `<A fields={[${field}]} />\n`),
    ]);
    if (two.ok) throw new Error("prepared");
    expect(two.diagnostics.map((row) => row.message)).toEqual([
      'The 1st replacement for src/routes/index.tsx: oldText occurs 2 times in the file, not 1. Nothing was applied. Resend the whole call with this replacement fixed: to change all 2, set "expectedMatches": 2; for fewer, add the same text from their excerpts in repair.params.excerpts to both oldText and newText, and set expectedMatches to the new count. Check: only this replacement changes. expectedMatches counts only this file; leave its replacement in src/routes/plants/[id].tsx as it is.',
    ]);
    // A file with a refused replacement of its own is not one to leave as it is.
    const refusedThere = await prepare(
      {
        files: [
          call(1, 1).files[0],
          {
            ...call(1, 1).files[1],
            replacements: [
              ...call(1, 1).files[1]!.replacements,
              { oldText: "missing", newText: "y" },
            ],
          },
        ],
      },
      files,
    );
    if (refusedThere.ok) throw new Error("prepared");
    expect(refusedThere.diagnostics).toHaveLength(2);
    expect(refusedThere.diagnostics[0]!.repair!.params).not.toHaveProperty("sameOldText");
    // Both refused: neither is named as one to leave.
    const both = await prepare(call(1, 2), files);
    if (both.ok) throw new Error("prepared");
    expect(both.diagnostics).toHaveLength(2);
    for (const row of both.diagnostics) {
      expect(row.message).not.toContain("as it is");
      expect(row.repair!.params).not.toHaveProperty("sameOldText");
    }
  });

  test("the other file named to leave is one whose replacement was read and passed, for a counted replacement found here", async () => {
    const counted = (path: string, expectedMatches: number) => ({
      kind: "replace",
      path,
      replacements: [{ oldText: "foo", newText: "bar", replaceAll: true, expectedMatches }],
    });
    const named = async (files: object[], sources: PatchAcceptedSourceFileV1[]) => {
      const result = await prepare({ files }, sources);
      if (result.ok) throw new Error("prepared");
      return result.diagnostics
        .filter((row) => row.file === "src/a.ts")
        .map((row) => (row.repair!.params as Record<string, unknown>).sameOldText);
    };
    // A zero match names no other file: src/b.ts holding the text is the elsewhere hint's job.
    expect(
      await named(
        [counted("src/a.ts", 1), counted("src/b.ts", 1)],
        [accepted("src/a.ts", "x\n"), accepted("src/b.ts", "foo\n")],
      ),
    ).toEqual([undefined]);
    // Without expectedMatches the count is not one the model copied between files.
    expect(
      await named(
        [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "foo", newText: "bar" }] },
          counted("src/b.ts", 1),
        ],
        [accepted("src/a.ts", "foo foo\n"), accepted("src/b.ts", "foo\n")],
      ),
    ).toEqual([undefined]);
    // A file after the eighth failure is never read.
    expect(
      await named(
        [
          counted("src/a.ts", 2),
          ...Array.from({ length: 7 }, (_, index) => ({
            kind: "replace",
            path: `src/m${index}.ts`,
            replacements: [{ oldText: "missing", newText: "y" }],
          })),
          counted("src/b.ts", 1),
        ],
        [
          accepted("src/a.ts", "foo\n"),
          ...Array.from({ length: 7 }, (_, index) => accepted(`src/m${index}.ts`, "x\n")),
          accepted("src/b.ts", "foo\n"),
        ],
      ),
    ).toEqual([undefined]);
    // A file that gave way after its replacement with this oldText passed is not named.
    expect(
      await named(
        [
          {
            kind: "replace",
            path: "src/b.ts",
            replacements: [
              { oldText: "foo", newText: "bar", replaceAll: true, expectedMatches: 1 },
              { oldText: "ab", newText: "x" },
              { oldText: "b", newText: "y" },
            ],
          },
          counted("src/a.ts", 2),
        ],
        [accepted("src/b.ts", "foo ab ab\n"), accepted("src/a.ts", "foo\n")],
      ),
    ).toEqual([undefined]);
    // A file whose replacement passed its count but passed the changed-bytes limit is not named.
    const bytes = await prepare({ files: [counted("src/a.ts", 2), counted("src/b.ts", 90_000)] }, [
      accepted("src/a.ts", "foo\n"),
      accepted("src/b.ts", "foo ".repeat(90_000)),
    ]);
    if (bytes.ok) throw new Error("prepared");
    expect(bytes.diagnostics.map((row) => row.code)).toEqual([
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
    ]);
    expect(bytes.diagnostics[0].repair!.params).not.toHaveProperty("sameOldText");
    // A later file read and passed is named, though it comes after the refused one.
    expect(
      await named(
        [counted("src/a.ts", 2), counted("src/b.ts", 1)],
        [accepted("src/a.ts", "foo\n"), accepted("src/b.ts", "foo\n")],
      ),
    ).toEqual(["src/b.ts"]);
  });

  // The call's 128 replacements: one in the other file and 127 here, the last of them 127th.
  test("a count refusal fits its bound with the other file's sentence, long paths, 'after', alike excerpts and seven other refusals", async () => {
    const long = (name: string) => `src/routes/${name.repeat(40)}/index.tsx`;
    const [refused, twin] = [long("refused"), long("twin")];
    const files = [
      {
        kind: "replace",
        path: twin,
        replacements: [{ oldText: "foo", newText: "bar", replaceAll: true, expectedMatches: 1 }],
      },
      {
        kind: "replace",
        path: refused,
        replacements: [
          { oldText: "zzz", newText: "foo" },
          { oldText: "export const held = 1;", newText: "y" },
          ...Array.from({ length: 6 }, (_, index) => ({
            oldText: `missing${index}`,
            newText: "y",
          })),
          ...Array.from({ length: 118 }, () => ({ oldText: "q", newText: "q" })),
          { oldText: "foo", newText: "bar", replaceAll: true, expectedMatches: 2 },
        ],
      },
    ];
    const block = `${"same\n".repeat(12)}foo\n${"same\n".repeat(12)}`;
    const sources = [accepted(twin, "foo\n"), accepted(refused, `${block.repeat(400)}zzz\n`)];
    const parsed = parseSourceEditRequestV1({ files });
    if (!parsed.ok) throw new Error("parse refused");
    const draft = [
      ...sources.map(({ path, source }) => ({ path, source })),
      { path: "src/held.ts", source: "export const held = 1;\n" },
    ];
    const result = await prepareParsedSourceEditChangeV1(
      parsed.value,
      sources,
      AUTHORING_MATCH_INPUTS_V2,
      { draft },
    );
    if (result.ok) throw new Error("prepared");
    expect(result.diagnostics).toHaveLength(SOURCE_EDIT_LIMITS_V1.refusedReplacements);
    for (const row of result.diagnostics)
      expect(Buffer.byteLength(row.message)).toBeLessThanOrEqual(512);
    expect(result.diagnostics[0].repair!.params).toMatchObject({ elsewhere: "src/held.ts" });
    const last = result.diagnostics.at(-1)!;
    expect(last.repair!.params).toMatchObject({
      replacement: 126,
      sameOldText: twin,
      indistinguishable: true,
    });
    expect(last.message).toMatch(
      /^The 127th replacement(?: for src\/routes\/\S+)?: oldText occurs 401 times in the file after this call's earlier replacements, not 2\./u,
    );
  });

  test("one refusal names at most eight count failures and reads the call no further", async () => {
    const result = await prepare(
      {
        files: Array.from({ length: 10 }, (_, index) => ({
          kind: "replace",
          path: `src/m${index}.ts`,
          replacements: [{ oldText: "missing", newText: "y" }],
        })),
      },
      Array.from({ length: 10 }, (_, index) => accepted(`src/m${index}.ts`, "x\n")),
    );
    if (result.ok) throw new Error("prepared");
    expect(result.diagnostics.map((row) => row.file)).toEqual(
      Array.from({ length: SOURCE_EDIT_LIMITS_V1.refusedReplacements }, (_, i) => `src/m${i}.ts`),
    );
    expect(result.diagnostics[0].message).toContain("with all 8 refused replacements fixed.");
  });

  test('a refusal says "after this call\'s earlier replacements" only when one of them changed its text', async () => {
    const messages = async (source: string, ...replacements: object[]) => {
      const result = await prepare(
        { files: [{ kind: "replace", path: "src/a.ts", replacements }] },
        [accepted("src/a.ts", source)],
      );
      if (result.ok) throw new Error("prepared");
      return result.diagnostics.map((row) => row.message);
    };
    // The 1st replacement rewrote the only `foo`.
    expect(
      await messages(
        "foo bar\n",
        { oldText: "foo", newText: "baz" },
        { oldText: "foo", newText: "q" },
      ),
    ).toEqual([
      expect.stringMatching(
        /^The 2nd replacement for src\/a\.ts: oldText is not in the file after this call's earlier replacements\. The 1st replacement changed it\./u,
      ),
    ]);
    // The 1st replacement made a third `ab`.
    expect(
      await messages("ab ab c\n", { oldText: "c", newText: "ab" }, { oldText: "ab", newText: "z" }),
    ).toEqual([
      expect.stringMatching(
        /^The 2nd replacement for src\/a\.ts: oldText occurs 3 times in the file after this call's earlier replacements, at line:column 1:1, 1:4, 1:7\./u,
      ),
    ]);
    // The 1st replacement changed other text, away from the excerpts' lines.
    expect(
      await messages(
        "ab 1\nab 2\n\n\n\n\nc\n",
        { oldText: "c", newText: "d" },
        { oldText: "ab", newText: "z" },
      ),
    ).toEqual([
      expect.stringMatching(
        /^The 2nd replacement for src\/a\.ts: oldText occurs 2 times in the file, at line:column 1:1, 2:1\./u,
      ),
    ]);
    /** The 2nd replacement's refusal after a 1st that rewrites `earlier`. */
    const after = async (source: string, earlier: string, rewritten: string, oldText: string) => {
      const result = await prepare(
        {
          files: [
            {
              kind: "replace",
              path: "src/a.ts",
              replacements: [
                { oldText: earlier, newText: rewritten },
                { oldText, newText: "q" },
              ],
            },
          ],
        },
        [accepted("src/a.ts", source)],
      );
      if (result.ok) throw new Error("prepared");
      const [row] = result.diagnostics;
      const params = row!.repair!.params as {
        input: string;
        locations: unknown;
        excerpts: readonly { lines: readonly string[] }[];
      };
      return {
        message: row!.message,
        params,
        shown: params.excerpts.map((e) => e.lines.join("\n")),
      };
    };
    // The 1st replacement moved the matches down two lines, away from their excerpts' lines: they
    // are named where the file the model read has them.
    const moved = await after("head\n\n\n\nab ab\n", "head\n", "head\nmore\nlines\n", "ab");
    expect(moved.message).toMatch(
      /^The 2nd replacement for src\/a\.ts: oldText occurs 2 times in the file, at line:column 5:1, 5:4\./u,
    );
    expect(moved.params).toMatchObject({
      input: "accepted",
      locations: [
        { line: 5, column: 1 },
        { line: 5, column: 4 },
      ],
    });
    expect(moved.shown.join("\n")).not.toContain("more");
    // Review repro: the 1st replacement changed a line the excerpts show; an excerpt of the
    // starting file would show `let first = 1;`, which no longer matches.
    const shown = await after(
      "let first = 1;\ntotal();\nlet second = 2;\ntotal();\n",
      "let first = 1;",
      "let first = 10;",
      "total();",
    );
    expect(shown.message).toMatch(
      /^The 2nd replacement for src\/a\.ts: oldText occurs 2 times in the file after this call's earlier replacements, at line:column 2:1, 4:1\./u,
    );
    expect(shown.params.input).toBe("draft");
    expect(shown.shown[0]).toContain("let first = 10;");
    expect(shown.shown.join("\n")).not.toContain("let first = 1;");
    expect(
      await messages("ab c\n", { oldText: "c", newText: "d" }, { oldText: "abc", newText: "z" }),
    ).toEqual([
      expect.stringMatching(/^The 2nd replacement for src\/a\.ts: oldText is not in the file\. /u),
    ]);
  });

  // Sweep6 20261128T131436991Z-3d32ef default.plant-stock.1 frames 2046 and 2414: the second of two
  // replacements that each matched twice was refused only after the first was fixed.
  test("names every replacement that matches several places in one refusal", async () => {
    const page =
      '<RecordForm fields={[{ name: "potSize", label: "Pot size" }, { name: "potLitres", required: false }]} />\n' +
      '<RecordForm fields={[{ name: "potSize", label: "Pot size" }, { name: "potLitres", required: false }]} />\n';
    const call = {
      files: [
        {
          kind: "replace",
          path: "src/server/plants.ts",
          replacements: [{ oldText: "potSize: text", newText: "potLitres: number" }],
        },
        {
          kind: "replace",
          path: "src/routes/index.tsx",
          replacements: [
            { oldText: '{ name: "potSize", label: "Pot size" }, ', newText: "" },
            {
              oldText: '{ name: "potLitres", required: false }',
              newText: '{ name: "potLitres", required: true }',
            },
          ],
        },
        {
          kind: "replace",
          path: "src/routes/other.tsx",
          replacements: [{ oldText: "x", newText: "y" }],
        },
      ],
    };
    const files = [
      accepted("src/server/plants.ts", "potSize: text\n"),
      accepted("src/routes/index.tsx", page),
      accepted("src/routes/other.tsx", "x x\n"),
    ];
    const result = await prepare(call, files);
    if (result.ok) throw new Error("prepared");
    expect(result.failure).toMatchObject({ path: "src/routes/index.tsx", replacement: 0 });
    expect(
      result.diagnostics.map((row) => [
        row.code,
        row.file,
        (row.repair!.params as { replacement?: number }).replacement,
      ]),
    ).toEqual([
      ["KST_REPLACEMENT_MATCH_COUNT_MISMATCH", "src/routes/index.tsx", 0],
      ["KST_REPLACEMENT_MATCH_COUNT_MISMATCH", "src/routes/index.tsx", 1],
      ["KST_REPLACEMENT_MATCH_COUNT_MISMATCH", "src/routes/other.tsx", 0],
    ]);
    expect(result.diagnostics[0].message).toContain(
      "Nothing was applied. Resend the whole call with all 3 refused replacements fixed:",
    );
    expect(result.diagnostics[0].message).toContain("Check: only the refused replacements change.");
    // A zero match after a deferred one whose text cannot meet it is named beside it.
    const later = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/routes/index.tsx",
            replacements: [
              { oldText: '{ name: "potSize", label: "Pot size" }, ', newText: "" },
              { oldText: "missing", newText: "" },
            ],
          },
        ],
      },
      [files[1]!],
    );
    if (later.ok) throw new Error("prepared");
    expect(
      later.diagnostics.map((row) => (row.repair!.params as { matches: number }).matches),
    ).toEqual([2, 0]);
    expect(later.diagnostics[0].message).toContain(
      "Resend the whole call with all 2 refused replacements fixed:",
    );
    // One whose text meets the deferred one's newText may come from leaving it out: it gives way.
    const meets = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "foo", newText: "bar" },
              { oldText: "bar baz", newText: "" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "foo foo baz\n")],
    );
    if (meets.ok) throw new Error("prepared");
    expect(meets.diagnostics).toHaveLength(1);
  });

  test("a later multi-match counts on the text with the deferred one applied, or gives way", async () => {
    const named = async (second: { oldText: string; newText: string }) => {
      const result = await prepare(
        {
          files: [
            {
              kind: "replace",
              path: "src/a.ts",
              replacements: [{ oldText: "foo", newText: "bar" }, second],
            },
          ],
        },
        [accepted("src/a.ts", "foo foo bar bar bar qux qux\n")],
      );
      if (result.ok) throw new Error("prepared");
      return result.diagnostics.map((row) => [
        (row.repair!.params as { replacement: number }).replacement,
        (row.repair!.params as { matches?: number }).matches,
      ]);
    };
    // `bar` occurs 3 times without the 1st replacement and 5 times with it: only the 1st is named.
    expect(await named({ oldText: "bar", newText: "baz" })).toEqual([[0, 2]]);
    // `qux` occurs twice either way: both are named.
    expect(await named({ oldText: "qux", newText: "q" })).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  test("a later replacement whose text overlaps a deferred one's gives way, in any entry of its file", async () => {
    const named = async (files: readonly object[], source: string) => {
      const result = await prepare({ files }, [accepted("src/a.ts", source)]);
      if (result.ok) throw new Error("prepared");
      return result.diagnostics.map(
        (row) => (row.repair!.params as { replacement: number }).replacement,
      );
    };
    const replace = (...replacements: { oldText: string; newText: string }[]) => ({
      kind: "replace",
      path: "src/a.ts",
      replacements,
    });
    // After the one-place resend of `foo`, `bar foo r f r f` holds `r f` 3 times, not 2.
    expect(
      await named(
        [replace({ oldText: "foo", newText: "bar" }, { oldText: "r f", newText: "x" })],
        "foo foo r f r f\n",
      ),
    ).toEqual([0]);
    // A second entry of the same file reads the first entry's deferral: `bar` gives way.
    expect(
      await named(
        [replace({ oldText: "foo", newText: "bar" }), replace({ oldText: "bar", newText: "baz" })],
        "foo foo bar bar bar\n",
      ),
    ).toEqual([0]);
    // An empty newText joins its neighbours: after the one-place resend of `X`, `bc X bc bc`
    // holds `bc` 3 times, not 2.
    expect(
      await named(
        [replace({ oldText: "X", newText: "" }, { oldText: "bc", newText: "y" })],
        "bXc X bc bc\n",
      ),
    ).toEqual([0]);
    // Only the resend at every `X` joins `a` and `b`: `ab ab ab` holds `ab` 3 times, not 1.
    expect(
      await named(
        [replace({ oldText: "X", newText: "" }, { oldText: "ab", newText: "y" })],
        "aXXb aXXb ab\n",
      ),
    ).toEqual([0]);
  });

  test("a deferred deletion's joins are checked against every later replacement of its file, up to eight matches", async () => {
    const named = async (source: string, ...later: object[]) => {
      const result = await prepare(
        {
          files: [
            {
              kind: "replace",
              path: "src/a.ts",
              replacements: [{ oldText: "X", newText: "" }, ...later],
            },
            { kind: "replace", path: "src/b.ts", replacements: [{ oldText: "q", newText: "y" }] },
          ],
        },
        [accepted("src/a.ts", source), accepted("src/b.ts", "q q\n")],
      );
      if (result.ok) throw new Error("prepared");
      return result.diagnostics.map(
        (row) => `${row.file}:${(row.repair!.params as { replacement: number }).replacement}`,
      );
    };
    // Later replacements that meet no join are read, each of them; the later file is read too.
    expect(
      await named(
        "aX aX\n",
        { oldText: "missing", newText: "y" },
        { oldText: "absent", newText: "z" },
      ),
    ).toEqual(["src/a.ts:0", "src/a.ts:1", "src/a.ts:2", "src/b.ts:0"]);
    // One that matches across a join gives way: `ab` where one or both `X` are deleted.
    expect(
      await named(
        "aXb aXb\n",
        { oldText: "missing", newText: "y" },
        { oldText: "ab", newText: "z" },
      ),
    ).toEqual(["src/a.ts:0", "src/a.ts:1", "src/b.ts:0"]);
    // The deletion's matches are found again after an applied replacement moved them: `ab` across
    // a join still gives way (the positions before `qqqq` would miss it).
    expect(
      await named(
        "q aXb aXb\n",
        { oldText: "q", newText: "qqqq" },
        { oldText: "ab", newText: "z" },
      ),
    ).toEqual(["src/a.ts:0", "src/b.ts:0"]);
    // `cd` appears only with both `X` deleted: the window skips the earlier deleted match too.
    expect(await named("cXXd\n", { oldText: "cd", newText: "z" })).toEqual([
      "src/a.ts:0",
      "src/b.ts:0",
    ]);
    // Past eight matches the 1st later replacement gives way unchecked (50,000 joins).
    expect(
      await named("aX".repeat(50_000), { oldText: `${"a".repeat(199)}b`, newText: "y" }),
    ).toEqual(["src/a.ts:0", "src/b.ts:0"]);
    expect(await named("aX ".repeat(9), { oldText: "missing", newText: "y" })).toEqual([
      "src/a.ts:0",
      "src/b.ts:0",
    ]);
    expect(await named("aX ".repeat(8), { oldText: "missing", newText: "y" })).toEqual([
      "src/a.ts:0",
      "src/a.ts:1",
      "src/b.ts:0",
    ]);
  });

  // Review repro: main named the deletion and the later multi-match; reading the file no further
  // after its first later replacement named only the deletion.
  test("a deferred field deletion, a passing replacement and a later multi-match are all read", async () => {
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: '{ name: "potSize" }, ', newText: "" },
              { oldText: "title = 1;", newText: "title = 2;" },
              { oldText: 'sort("name");', newText: 'sort("id");' },
            ],
          },
        ],
      },
      [
        accepted(
          "src/a.ts",
          'f([{ name: "potSize" }, { name: "x" }]);\ng([{ name: "potSize" }, { name: "y" }]);\ntitle = 1;\nsort("name");\nsort("name");\n',
        ),
      ],
    );
    if (result.ok) throw new Error("prepared");
    expect(result.diagnostics.map((row) => row.repair!.params.replacement)).toEqual([0, 2]);
  });

  test("the first zero match of a refusal shows lines; later ones point at the same file's whole lines or say to read it", async () => {
    const missing = (count: number, from = 0) =>
      Array.from({ length: count }, (_, index) => ({
        oldText: `missing ${from + index}`,
        newText: "y",
      }));
    const result = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: missing(4) },
          { kind: "replace", path: "src/b.ts", replacements: missing(1, 4) },
        ],
      },
      [accepted("src/a.ts", "short\n"), accepted("src/b.ts", "other\n")],
    );
    if (result.ok) throw new Error("prepared");
    expect(result.diagnostics.map((row) => row.repair!.params.lines)).toEqual([
      ["1\tshort"],
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(result.diagnostics[3]!.message).toBe(
      "The 4th replacement for src/a.ts: oldText is not in the file. Copy oldText from the file's lines in the 1st replacement's diagnostic. Nothing was applied; resend the whole call with all 5 refused replacements fixed.",
    );
    expect(result.diagnostics[4]!.message).toBe(
      "The 1st replacement for src/b.ts: oldText is not in the file. Read it with source_read and copy oldText from it. Nothing was applied; resend the whole call with all 5 refused replacements fixed.",
    );
  });

  test("a file that gives way stops reading; a later file's multi-match is still named", async () => {
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "foo", newText: "bar" },
              { oldText: "bar", newText: "baz" },
            ],
          },
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "nope", newText: "y" }] },
          { kind: "replace", path: "src/b.ts", replacements: [{ oldText: "x", newText: "y" }] },
        ],
      },
      [accepted("src/a.ts", "foo foo bar\n"), accepted("src/b.ts", "x x\n")],
    );
    if (result.ok) throw new Error("prepared");
    expect(
      result.diagnostics.map((row) => {
        const params = row.repair!.params as { path: string; replacement: number };
        return [params.path, params.replacement];
      }),
    ).toEqual([
      ["src/a.ts", 0],
      ["src/b.ts", 0],
    ]);
  });

  test("a missing source file is named beside the deferred multi-matches", async () => {
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "foo", newText: "bar" }],
          },
          { kind: "replace", path: "src/b.ts", replacements: [{ oldText: "x", newText: "y" }] },
        ],
      },
      [accepted("src/a.ts", "foo foo\n")],
    );
    if (result.ok) throw new Error("prepared");
    expect(result.diagnostics.map((row) => row.code)).toEqual([
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      expect.not.stringMatching(/^KST_REPLACEMENT_MATCH_COUNT_MISMATCH$/u),
    ]);
  });

  test("uses cumulative file-local indices and scratch input across entries", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "A", newText: "B" }] },
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "missing", newText: "C" }],
          },
        ],
      },
      [accepted("src/a.ts", "A")],
      AUTHORING_MATCH_INPUTS_V3,
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
          repair: {
            params: { replacement: 1, input: "patch-scratch", matches: 0 },
          },
        },
      ],
    });
  });

  test("keeps original matching and overlap authority across repeated entries", async () => {
    const files = [
      { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "abc", newText: "X" }] },
      { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "def", newText: "Y" }] },
    ];
    const valid = await prepare({ mode: "original", files }, [accepted("src/a.ts", "abcdef")]);
    expect(valid).toMatchObject({
      ok: true,
      value: { changedUtf8Bytes: 8, delta: { operations: [{ targetSource: "XY" }] } },
    });
    const collision = await prepare(
      {
        mode: "original",
        files: [
          files[0],
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "cde", newText: "Y" }],
          },
        ],
      },
      [accepted("src/a.ts", "abcdef")],
    );
    expect(collision).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_REPLACEMENTS_OVERLAP",
          repair: {
            params: { firstReplacement: 0, secondReplacement: 1 },
          },
        },
      ],
    });
    const inserted = await prepare(
      {
        mode: "original",
        files: [
          files[0],
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "X", newText: "Y" }],
          },
        ],
      },
      [accepted("src/a.ts", "abcdef")],
    );
    expect(inserted).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
          repair: {
            params: { replacement: 1, input: "accepted" },
          },
        },
      ],
    });
  });

  test("counts cancelling repeated entries and preserves their exact request identity", async () => {
    const files = [
      { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "A", newText: "B" }] },
      { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "B", newText: "A" }] },
    ];
    const result = await prepare({ files }, [accepted("src/a.ts", "A")]);
    expect(result).toMatchObject({
      ok: true,
      value: { kind: "unchanged", addressedPaths: ["src/a.ts"], changedUtf8Bytes: 4 },
    });
    const parsed = parseSourceEditRequestV1({ files });
    const combined = parseSourceEditRequestV1({
      files: [{ ...files[0], replacements: files.flatMap((file) => file.replacements) }],
    });
    if (!parsed.ok || !combined.ok) throw new Error("expected parsed updates");
    expect(parsed.value.canonicalIntent).not.toEqual(combined.value.canonicalIntent);
    for (const other of [
      { kind: "write", path: "src/a.ts", source: "A" },
      { kind: "delete", path: "src/a.ts" },
    ]) {
      expect(parseSourceEditRequestV1({ files: [files[0], other] })).toMatchObject({
        ok: false,
        diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }],
      });
      expect(parseSourceEditRequestV1({ files: [other, files[0]] })).toMatchObject({
        ok: false,
        diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }],
      });
    }
    expect(
      parseSourceEditRequestV1({ files: Array.from({ length: 65 }, () => files[0]) }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: { params: { axis: "file-operations" } },
        },
      ],
    });
  });

  test("projects write, replace, and delete atomically and sorts addressed paths", async () => {
    const request: SourceEditRequestV1 = {
      files: [
        { kind: "delete", path: "src/z.css" },
        { kind: "write", path: "src/a.ts", source: "export const a = 1;\n" },
        {
          kind: "replace",
          path: "src/m.tsx",
          replacements: [{ oldText: "  return <p>old</p>;", newText: "  return <p>new</p>;" }],
        },
      ],
    };
    const result = await prepare(request, [
      accepted(
        "src/m.tsx",
        "export function M() {\n  return <p>old</p>;\n}\n",
        `b3:${"a".repeat(32)}`,
      ),
      accepted("src/z.css", "body {}\n", `b3:${"b".repeat(32)}`),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.addressedPaths).toEqual(["src/a.ts", "src/m.tsx", "src/z.css"]);
    expect(result.value.delta.operations.map((row) => [row.operation, row.path])).toEqual([
      ["create", "src/a.ts"],
      ["replace", "src/m.tsx"],
      ["delete", "src/z.css"],
    ]);
    expect(result.value.changed).toEqual({
      created: ["src/a.ts"],
      updated: ["src/m.tsx"],
      deleted: ["src/z.css"],
    });
    const updated = result.value.delta.operations[1];
    expect(updated).toMatchObject({
      operation: "replace",
      expectedSourceContentHash: `b3:${"a".repeat(32)}`,
    });
    if (updated?.operation !== "replace") return;
    expect(updated.targetSource).toBe("export function M() {\n  return <p>new</p>;\n}\n");
    expect(result.value.sourceChange.changes.map((row) => [row.operation, row.path])).toEqual([
      ["create-source-unit", "src/a.ts"],
      ["replace-source-unit", "src/m.tsx"],
      ["remove-source-unit", "src/z.css"],
    ]);
    expect(envelopeTokensIn(result.value.sourceChange)).toEqual([]);
    expect(encodeSourceChangeV1(result.value.sourceChange)).toEqual(
      encodeSourceChangeV1(canonicalSourceChangeV1(result.value.sourceChange)),
    );
  });

  test("preserves whitespace, CRLF, and terminal-newline fidelity", async () => {
    const spaced = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "  foo", newText: "  bar" }],
          },
        ],
      },
      [accepted("src/a.ts", "  foo")],
    );
    expect(spaced.ok).toBe(true);
    if (!spaced.ok || spaced.value.kind !== "prepared") return;
    expect(spaced.value.delta.operations[0]).toMatchObject({ targetSource: "  bar" });

    for (const eol of ["\n", "\r\n"] as const) {
      const result = await prepare(
        {
          files: [
            { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
          ],
        },
        [accepted("src/a.ts", `a${eol}`)],
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind !== "prepared") continue;
      expect(result.value.delta.operations[0]).toMatchObject({ targetSource: `b${eol}` });
    }

    const noTerminal = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
        ],
      },
      [accepted("src/a.ts", "a")],
    );
    expect(noTerminal.ok).toBe(true);
    if (!noTerminal.ok || noTerminal.value.kind !== "prepared") return;
    expect(noTerminal.value.delta.operations[0]).toMatchObject({ targetSource: "b" });
  });

  test("deletes matched text with empty newText and inserts by replacing an anchor", async () => {
    const removed = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "gone", newText: "" }] },
        ],
      },
      [accepted("src/a.ts", "keep gone keep")],
    );
    expect(removed.ok).toBe(true);
    if (!removed.ok || removed.value.kind !== "prepared") return;
    expect(removed.value.delta.operations[0]).toMatchObject({ targetSource: "keep  keep" });

    const inserted = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "anchor", newText: "anchor\ninserted" }],
          },
        ],
      },
      [accepted("src/a.ts", "before anchor after\n")],
    );
    expect(inserted.ok).toBe(true);
    if (!inserted.ok || inserted.value.kind !== "prepared") return;
    expect(inserted.value.delta.operations[0]).toMatchObject({
      targetSource: "before anchor\ninserted after\n",
    });
  });

  test("defaults to ordered matching, edits inserted text, and can revisit a span", async () => {
    const chained = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "A", newText: "B" },
              { oldText: "B", newText: "C" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "value A;\n")],
    );
    expect(chained.ok).toBe(true);
    if (!chained.ok || chained.value.kind !== "prepared") return;
    expect(chained.value.delta.operations[0]).toMatchObject({ targetSource: "value C;\n" });

    const revisited = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "hello", newText: "hello!" },
              { oldText: "hello!", newText: "hi" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "hello")],
    );
    expect(revisited.ok).toBe(true);
    if (!revisited.ok || revisited.value.kind !== "prepared") return;
    expect(revisited.value.delta.operations[0]).toMatchObject({ targetSource: "hi" });
  });

  test("matches original spans without exposing earlier draft text and applies descending offsets", async () => {
    const result = await prepare(
      {
        mode: "original",
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "012", newText: "AB" },
              { oldText: "789", newText: "C" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "0123456789")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.delta.operations[0]).toMatchObject({ targetSource: "AB3456C" });

    const draftHidden = await prepare(
      {
        mode: "original",
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "aaa", newText: "bbb" },
              { oldText: "bbb", newText: "ccc" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "aaa\nbbb\n")],
    );
    expect(draftHidden.ok).toBe(true);
    if (!draftHidden.ok || draftHidden.value.kind !== "prepared") return;
    expect(draftHidden.value.delta.operations[0]).toMatchObject({ targetSource: "bbb\nccc\n" });
  });

  test("rejects zero-match and multiple-match replacements, counting overlapping occurrences", async () => {
    const zero = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "missing", newText: "next" }],
          },
        ],
      },
      [accepted("src/a.ts", "one\n")],
    );
    expect(zero).toMatchObject({
      ok: false,
      failure: {
        kind: "matching",
        mode: "ordered",
        path: "src/a.ts",
        replacement: 0,
        input: "working-draft",
      },
      diagnostics: [
        {
          code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
          repair: {
            params: {
              replacement: 0,
              mode: "ordered",
              input: "accepted",
              matches: 0,
              locations: [],
              omittedLocations: 0,
            },
          },
        },
      ],
    });
    expect(zero).not.toHaveProperty("value");

    const multiple = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "same", newText: "next" }],
          },
        ],
      },
      [accepted("src/a.ts", "same\nsame\n")],
    );
    expect(multiple).toMatchObject({
      ok: false,
      diagnostics: [
        {
          repair: {
            params: {
              matches: 2,
              locations: [
                { line: 1, column: 1 },
                { line: 2, column: 1 },
              ],
              omittedLocations: 0,
            },
          },
        },
      ],
    });

    const overlapping = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "aa", newText: "b" }] },
        ],
      },
      [accepted("src/a.ts", "aaa")],
    );
    expect(overlapping).toMatchObject({
      ok: false,
      diagnostics: [
        {
          repair: {
            params: {
              matches: 2,
              locations: [
                { line: 1, column: 1 },
                { line: 1, column: 2 },
              ],
              omittedLocations: 0,
            },
          },
        },
      ],
    });

    const bounded = await prepare(
      {
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "x", newText: "y" }] },
        ],
      },
      [accepted("src/a.ts", "x".repeat(10))],
    );
    expect(bounded).toMatchObject({
      ok: false,
      diagnostics: [{ repair: { params: { matches: 10, omittedLocations: 2 } } }],
    });
    if (bounded.ok) return;
    const locations = bounded.diagnostics[0]?.repair?.params.locations;
    expect(Array.isArray(locations) && locations).toHaveLength(8);
  });

  test("labels the first ordered replacement as accepted and later ones as draft", async () => {
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "start", newText: "mid" },
              { oldText: "missing", newText: "end" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "start")],
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { replacement: 1, input: "patch-scratch" },
      diagnostics: [{ repair: { params: { replacement: 1, input: "draft", matches: 0 } } }],
    });
  });

  test("spells a zero-match refusal for the bound lifecycle revision", async () => {
    const request = {
      files: [
        {
          kind: "replace",
          path: "src/a.ts",
          replacements: [{ oldText: "missing", newText: "next" }],
        },
      ],
    };
    const bound = [accepted("src/a.ts", "one\n")];

    // The message never spells the match input; only its params do.
    const message =
      "The 1st replacement for src/a.ts: oldText is not in the file. repair.params.lines holds the whole file, numbered. Copy oldText from these lines, leaving out the line number and tab that start each one.";
    const two = await prepare(request, bound, AUTHORING_MATCH_INPUTS_V2);
    if (two.ok) throw new Error("expected a refusal");
    expect(two.diagnostics[0]).toMatchObject({
      code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      message,
      repair: { params: { input: "accepted", lines: ["1\tone"] } },
    });

    const three = await prepare(request, bound, AUTHORING_MATCH_INPUTS_V3);
    if (three.ok) throw new Error("expected a refusal");
    expect(three.diagnostics[0]).toMatchObject({
      code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      message,
      repair: { params: { input: "working-draft" } },
    });
    // A zero-match refusal is the most common revision-3 outcome; its own
    // result owner has to accept the spelling it was given.
    expect(ownAuthoringDiagnosticV3(three.diagnostics[0]).code).toBe(
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
    );
  });

  test("rejects overlapping original spans at the first request-order collision", async () => {
    const first = await prepare(
      {
        mode: "original",
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "abc", newText: "X" },
              { oldText: "cde", newText: "Y" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "abcdef")],
    );
    expect(first).toMatchObject({
      ok: false,
      failure: {
        kind: "matching",
        mode: "original",
        path: "src/a.ts",
        replacement: 1,
        input: "working-draft",
      },
      diagnostics: [
        {
          code: "KST_REPLACEMENTS_OVERLAP",
          repair: { params: { firstReplacement: 0, secondReplacement: 1, mode: "original" } },
        },
      ],
    });

    const later = await prepare(
      {
        mode: "original",
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: "abc", newText: "X" },
              { oldText: "fgh", newText: "Y" },
              { oldText: "bcd", newText: "Z" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", "abcdefgh")],
    );
    expect(later).toMatchObject({
      ok: false,
      diagnostics: [{ repair: { params: { firstReplacement: 0, secondReplacement: 2 } } }],
    });
  });

  test("enforces replace/delete presence preconditions and selected paths", async () => {
    expect(await refusalCode({ files: [{ kind: "delete", path: "src/a.ts" }] })).toBe(
      "KST_SOURCE_PATH_CONFLICT",
    );
    expect(
      await refusalCode({
        files: [
          { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
        ],
      }),
    ).toBe("KST_SOURCE_PATH_CONFLICT");
    for (const path of ["../a.ts", ".karst/a.ts", "src/a.module.css", "src/a.d.ts", "src/a.json"]) {
      expect(await refusalCode({ files: [{ kind: "write", path, source: "" }] })).toBe(
        "KST_SOURCE_PATH_CONFLICT",
      );
    }
  });

  test("processes files in request order and returns no partial Source Change", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "replace", path: "src/z.ts", replacements: [{ oldText: "z", newText: "Z" }] },
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "missing", newText: "A" }],
          },
        ],
      },
      [accepted("src/z.ts", "z"), accepted("src/a.ts", "present")],
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "matching", path: "src/a.ts", replacement: 0 },
      diagnostics: [
        { code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH", repair: { params: { path: "src/a.ts" } } },
      ],
    });
    expect(result).not.toHaveProperty("value");
    expect(result).not.toHaveProperty("sourceChange");
  });

  test("uses the supplied host hash rather than recomputing content", async () => {
    const supplied = `b3:${"a".repeat(32)}` as const;
    const source = "export const value = 1;\n";
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "value = 1", newText: "value = 2" }],
          },
        ],
      },
      [accepted("src/a.ts", source, supplied)],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.delta.operations[0]).toMatchObject({ expectedSourceContentHash: supplied });
    expect(supplied).not.toBe(await sourceContentHash(ENCODER.encode(source)));
  });
});

describe("replace write sets the complete file", () => {
  const OLD_HASH = `b3:${"c".repeat(32)}` as const;

  test("creates an absent path and overwrites an existing one against its supplied hash", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "write", path: "src/new.ts", source: "export const n = 1;\n" },
          { kind: "write", path: "src/old.ts", source: "export const o = 2;\n" },
        ],
      },
      [accepted("src/old.ts", "export const o = 1;\n", OLD_HASH)],
    );
    expect(result.ok && result.value.kind).toBe("prepared");
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.delta.operations).toEqual([
      { operation: "create", path: "src/new.ts", targetSource: "export const n = 1;\n" },
      {
        operation: "replace",
        path: "src/old.ts",
        expectedSourceContentHash: OLD_HASH,
        targetSource: "export const o = 2;\n",
      },
    ]);
    expect(result.value.changed).toEqual({
      created: ["src/new.ts"],
      updated: ["src/old.ts"],
      deleted: [],
    });
    expect(result.value.changedUtf8Bytes).toBe(20 + 20 + 20);
    expect(result.value.sourceChange.changes.map((row) => [row.operation, row.path])).toEqual([
      ["create-source-unit", "src/new.ts"],
      ["replace-source-unit", "src/old.ts"],
    ]);
  });

  test("writes empty source exactly for absent and existing paths", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "write", path: "src/empty.ts", source: "" },
          { kind: "write", path: "src/old.ts", source: "" },
        ],
      },
      [accepted("src/old.ts", "abc", OLD_HASH)],
    );
    expect(result.ok && result.value.kind).toBe("prepared");
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.delta.operations).toEqual([
      { operation: "create", path: "src/empty.ts", targetSource: "" },
      {
        operation: "replace",
        path: "src/old.ts",
        expectedSourceContentHash: OLD_HASH,
        targetSource: "",
      },
    ]);
    expect(result.value.changedUtf8Bytes).toBe(3);
  });

  test("an identical write is unchanged but still counts prior plus next work", async () => {
    const source = "export const same = 1;\n";
    expect(
      await prepare({ files: [{ kind: "write", path: "src/a.ts", source }] }, [
        accepted("src/a.ts", source),
      ]),
    ).toMatchObject({
      ok: true,
      value: {
        kind: "unchanged",
        addressedPaths: ["src/a.ts"],
        changedUtf8Bytes: 2 * source.length,
      },
    });
    const atSourceLimit = "x".repeat(SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes);
    expect(
      await prepare({ files: [{ kind: "write", path: "src/a.ts", source: atSourceLimit }] }, [
        accepted("src/a.ts", atSourceLimit),
      ]),
    ).toMatchObject({
      ok: true,
      value: { kind: "unchanged", changedUtf8Bytes: SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes },
    });
    // The no-op's work leaves no room for a one-byte delete.
    expect(
      await prepare(
        {
          files: [
            { kind: "write", path: "src/a.ts", source: atSourceLimit },
            { kind: "delete", path: "src/b.css" },
          ],
        },
        [accepted("src/a.ts", atSourceLimit), accepted("src/b.css", "x")],
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: {
            params: {
              axis: "changed-utf8-bytes",
              limit: SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes,
              actual: SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes + 1,
            },
          },
        },
      ],
    });
  });

  test("bounds supplied source bytes at parse and prior plus next bytes at preparation", async () => {
    const supplied = "y".repeat(SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes);
    expect(
      parseSourceEditRequestV1({
        files: [
          { kind: "write", path: "src/a.ts", source: supplied.slice(1) },
          { kind: "replace", path: "src/b.ts", replacements: [{ oldText: "a", newText: "" }] },
        ],
      }),
    ).toMatchObject({ ok: true });
    expect(
      parseSourceEditRequestV1({
        files: [
          { kind: "write", path: "src/a.ts", source: supplied },
          { kind: "replace", path: "src/b.ts", replacements: [{ oldText: "a", newText: "" }] },
        ],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: {
            params: {
              axis: "source-utf8-bytes",
              actual: SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes + 1,
            },
          },
        },
      ],
    });
    const prior = "x".repeat(SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes - supplied.length + 1);
    expect(
      await prepare({ files: [{ kind: "write", path: "src/a.ts", source: supplied }] }, [
        accepted("src/a.ts", prior),
      ]),
    ).toMatchObject({
      ok: false,
      failure: { kind: "matching" },
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: {
            params: {
              axis: "changed-utf8-bytes",
              actual: SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes + 1,
            },
          },
        },
      ],
    });
    expect(
      await prepare({ files: [{ kind: "write", path: "src/a.ts", source: supplied }] }, [
        accepted("src/a.ts", prior.slice(1)),
      ]),
    ).toMatchObject({ ok: true, value: { kind: "prepared" } });
  });

  test("a later refusal leaves no partial change from an earlier write", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "write", path: "src/a.ts", source: "export const a = 2;\n" },
          {
            kind: "replace",
            path: "src/b.ts",
            replacements: [{ oldText: "missing", newText: "x" }],
          },
        ],
      },
      [accepted("src/a.ts", "export const a = 1;\n"), accepted("src/b.ts", "present")],
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { path: "src/b.ts" },
      diagnostics: [{ code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH" }],
    });
    expect(result).not.toHaveProperty("value");
    for (const files of [
      [
        { kind: "write", path: "src/a.ts", source: "a" },
        { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
      ],
      [
        { kind: "replace", path: "src/a.ts", replacements: [{ oldText: "a", newText: "b" }] },
        { kind: "write", path: "src/a.ts", source: "a" },
      ],
      [
        { kind: "write", path: "src/a.ts", source: "a" },
        { kind: "delete", path: "src/a.ts" },
      ],
    ]) {
      expect(parseSourceEditRequestV1({ files })).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_SOURCE_EDIT_REQUEST_INVALID",
            repair: { params: { reason: "operation-precondition", field: "src/a.ts", index: 1 } },
          },
        ],
      });
    }
  });
});

describe("source-edit equality and bounds", () => {
  test("a lone same-text replacement is skipped without matching and leaves the call unchanged", async () => {
    for (const source of ["same\n", "same same\n", "other\n"]) {
      const result = await prepare(
        {
          files: [
            {
              kind: "replace",
              path: "src/a.ts",
              replacements: [{ oldText: "same", newText: "same" }],
            },
          ],
        },
        [accepted("src/a.ts", source)],
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          kind: "unchanged",
          addressedPaths: ["src/a.ts"],
          changedUtf8Bytes: 0,
          replacements: [
            { path: "src/a.ts", replacement: 0, matches: 0, changed: 0, skipped: "identical" },
          ],
        },
      });
    }
  });

  test.each(["ordered", "original"] as const)(
    "a same-text replacement is skipped whatever its count and the rest applies, in %s mode",
    async (mode) => {
      const request = (oldText: string) => ({
        mode,
        files: [
          {
            kind: "replace",
            path: "src/app.tsx",
            replacements: [
              { oldText: "const a = 1;", newText: "const a = 2;" },
              { oldText, newText: oldText },
            ],
          },
        ],
      });
      const source = "const a = 1;\nconst list=createMemo(rows);\nsame\nsame\n";
      for (const oldText of [
        "const list = createMemo(rows);",
        "same",
        "const list=createMemo(rows);",
      ]) {
        const result = await prepare(request(oldText), [accepted("src/app.tsx", source)]);
        expect(result).toMatchObject({
          ok: true,
          value: {
            delta: { operations: [{ targetSource: source.replace("a = 1", "a = 2") }] },
            replacements: [
              { replacement: 0, matches: 1, changed: 1 },
              { replacement: 1, matches: 0, changed: 0, skipped: "identical" },
            ],
          },
        });
      }
    },
  );

  test("an oldText that spells a line break as the two characters \\n says so, and only when the file holds the text with real line breaks", async () => {
    // The 2026-11-26 sweep's support-dashboard edit: the second replacement escaped its newline.
    const source =
      'export default function Page() {\n  return (\n    <main class="mx-auto grid">\n      <List />\n    </main>\n  );\n}\n';
    const request = (oldText: string) => ({
      files: [
        {
          kind: "replace",
          path: "src/routes/index.tsx",
          replacements: [
            { oldText: "      <List />", newText: "      <Card />\n      <List />" },
            { oldText, newText: 'const weekly = 1;\\n  return (\\n    <main class="mx-auto grid' },
          ],
        },
      ],
    });
    const escaped = await prepare(request('  return (\\n    <main class="mx-auto grid'), [
      accepted("src/routes/index.tsx", source),
    ]);
    if (escaped.ok) throw new Error("expected a refusal");
    expect(escaped.diagnostics[0]).toMatchObject({
      code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      message:
        "The 2nd replacement for src/routes/index.tsx: oldText is not in the file. Its oldText has a backslash then n where the file has a line break. Resend the whole call with a line break for each backslash-n in oldText, and in newText where you mean a new line.",
      repair: { params: { replacement: 1, matches: 0, escapedNewline: true } },
    });
    const three = await prepare(
      request('  return (\\n    <main class="mx-auto grid'),
      [accepted("src/routes/index.tsx", source)],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (three.ok) throw new Error("expected a refusal");
    expect(ownAuthoringDiagnosticV3(three.diagnostics[0]).repair).toMatchObject({
      params: { escapedNewline: true },
    });
    // Unescaped, the text is still not in the file: no claim.
    const absent = await prepare(request("  return (\\n    <section"), [
      accepted("src/routes/index.tsx", source),
    ]);
    if (absent.ok) throw new Error("expected a refusal");
    expect(absent.diagnostics[0].message).not.toMatch(/backslash/u);
    expect(absent.diagnostics[0].repair!.params).not.toHaveProperty("escapedNewline");
  });

  // Sweep8 20261129T101713804Z-44d6bd hand-written.tool-library.1 frame 4854: oldText doubled every
  // backslash (four where the file had two).
  test("an oldText that doubles each backslash says so, and only when the file holds the halved text", async () => {
    const file = accepted(
      "src/operations.ts",
      "if (!/^\\\\d{4}-\\\\d{2}-\\\\d{2}$/.test(dueDateValue)) return false;\n",
    );
    const request = (oldText: string) => ({
      files: [
        {
          kind: "replace",
          path: "src/operations.ts",
          replacements: [{ oldText, newText: "/^\\\\d{4}-\\\\d{2}-\\\\d{2}$/" }],
        },
      ],
    });
    const doubled = await prepare(request("/^\\\\\\\\d{4}-\\\\\\\\d{2}-\\\\\\\\d{2}$/"), [file]);
    if (doubled.ok) throw new Error("expected a refusal");
    expect(doubled.diagnostics[0]).toMatchObject({
      code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      message:
        "The 1st replacement for src/operations.ts: oldText is not in the file. Its oldText has two backslashes where the file has one (JSON writes one backslash as \\\\). Resend the whole call with each pair made one in oldText, and in newText where you mean one.",
      repair: { params: { matches: 0, escapedBackslash: true } },
    });
    expect(doubled.diagnostics[0].repair!.params).not.toHaveProperty("lines");
    const three = await prepare(
      request("/^\\\\\\\\d{4}-\\\\\\\\d{2}-\\\\\\\\d{2}$/"),
      [file],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (three.ok) throw new Error("expected a refusal");
    expect(ownAuthoringDiagnosticV3(three.diagnostics[0]).repair).toMatchObject({
      params: { escapedBackslash: true },
    });
    // Halved, the text is still not in the file: no claim.
    const absent = await prepare(request("/^\\\\\\\\w{4}$/"), [file]);
    if (absent.ok) throw new Error("expected a refusal");
    expect(absent.diagnostics[0].message).not.toMatch(/backslash/u);
    expect(absent.diagnostics[0].repair!.params).not.toHaveProperty("escapedBackslash");
    // The file the call started from held the oldText and its 1st replacement changed it: that is
    // named, though the file holds the halved text.
    const changed = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: String.raw`p\\q`, newText: "z" },
              { oldText: String.raw`p\\q`, newText: "y" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", String.raw`p\\q p\q`)],
    );
    if (changed.ok) throw new Error("expected a refusal");
    expect(changed.diagnostics[0].repair!.params).toMatchObject({ changedBy: 0 });
    expect(changed.diagnostics[0].repair!.params).not.toHaveProperty("escapedBackslash");
  });

  test("an escaped oldText beside other refused replacements says to resend the call with all of them fixed", async () => {
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [
              { oldText: String.raw`p\\q`, newText: "y" },
              { oldText: String.raw`one\ntwo`, newText: "y" },
              { oldText: "missing", newText: "y" },
            ],
          },
        ],
      },
      [accepted("src/a.ts", String.raw`p\q` + "\none\ntwo\n")],
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics.map((row) => row.message).slice(0, 2)).toEqual([
      String.raw`The 1st replacement for src/a.ts: oldText is not in the file. Its oldText has two backslashes where the file has one (JSON writes one backslash as \\): make each pair one in oldText, and in newText where you mean one. Nothing was applied; resend the whole call with all 3 refused replacements fixed.`,
      "The 2nd replacement for src/a.ts: oldText is not in the file. Its oldText has a backslash then n where the file has a line break: put a line break for each backslash-n in oldText, and in newText where you mean a new line. Nothing was applied; resend the whole call with all 3 refused replacements fixed.",
    ]);
  });

  test("counts cancelling ordered edits as work and omits them from the raw delta", async () => {
    const result = await prepare(
      {
        files: [
          { kind: "write", path: "src/a.ts", source: "export const a = 1;" },
          {
            kind: "replace",
            path: "src/z.ts",
            replacements: [
              { oldText: "A", newText: "B" },
              { oldText: "B", newText: "A" },
            ],
          },
        ],
      },
      [accepted("src/z.ts", "A")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.addressedPaths).toEqual(["src/a.ts", "src/z.ts"]);
    expect(result.value.delta.operations.map((row) => row.path)).toEqual(["src/a.ts"]);
    expect(result.value.changed).toEqual({ created: ["src/a.ts"], updated: [], deleted: [] });
    expect(result.value.changedUtf8Bytes).toBe(ENCODER.encode("export const a = 1;").length + 4);
  });

  test("enforces encoded-request, source-string, path, file, replacement, and work bounds", async () => {
    const createOverhead = Buffer.byteLength(
      '{"files":[{"kind":"write","path":"src/a.ts","source":""}]}',
      "utf8",
    );
    const sourceAtLimit = "x".repeat(SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes);
    expect(
      parseSourceEditRequestV1({
        files: [{ kind: "write", path: "src/a.ts", source: sourceAtLimit }],
      }).ok,
    ).toBe(true);
    expect(
      parseSourceEditRequestV1({
        files: [{ kind: "write", path: "src/a.ts", source: `${sourceAtLimit}x` }],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: { params: { axis: "source-utf8-bytes" } },
        },
      ],
    });
    const encodedOverSource = "x".repeat(
      SOURCE_EDIT_LIMITS_V1.encodedRequestUtf8Bytes - createOverhead + 1,
    );
    expect(
      parseSourceEditRequestV1({
        files: [{ kind: "write", path: "src/a.ts", source: encodedOverSource }],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: { params: { axis: "encoded-request-utf8-bytes" } },
        },
      ],
    });

    const atPath = `${"a".repeat(SOURCE_EDIT_LIMITS_V1.pathUtf8Bytes - 3)}.ts`;
    expect(
      parseSourceEditRequestV1({ files: [{ kind: "write", path: atPath, source: "" }] }).ok,
    ).toBe(true);
    const overPath = `${"a".repeat(SOURCE_EDIT_LIMITS_V1.pathUtf8Bytes - 2)}.ts`;
    expect(
      parseSourceEditRequestV1({ files: [{ kind: "write", path: overPath, source: "" }] }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: { params: { axis: "path-utf8-bytes" } },
        },
      ],
    });

    const files = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        kind: "write" as const,
        path: `src/a${index}.ts`,
        source: "",
      }));
    expect(parseSourceEditRequestV1({ files: files(64) }).ok).toBe(true);
    expect(parseSourceEditRequestV1({ files: files(65) })).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: { params: { axis: "file-operations" } },
        },
      ],
    });

    const replacements = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        oldText: `OLD_${index}_END`,
        newText: `NEW_${index}_END`,
      }));
    const sourceText = `${Array.from({ length: 129 }, (_, index) => `OLD_${index}_END`).join("\n")}\n`;
    expect(
      (
        await prepare(
          {
            files: [{ kind: "replace", path: "src/a.ts", replacements: replacements(128) }],
          },
          [accepted("src/a.ts", sourceText)],
        )
      ).ok,
    ).toBe(true);
    expect(
      parseSourceEditRequestV1({
        files: [{ kind: "replace", path: "src/a.ts", replacements: replacements(129) }],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE", repair: { params: { axis: "replacements" } } },
      ],
    });

    const deleteAtLimit = await prepare({ files: [{ kind: "delete", path: "src/a.css" }] }, [
      accepted("src/a.css", "x".repeat(SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes)),
    ]);
    expect(deleteAtLimit.ok).toBe(true);
    const deleteOver = await prepare({ files: [{ kind: "delete", path: "src/a.css" }] }, [
      accepted("src/a.css", "x".repeat(SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes + 1)),
    ]);
    expect(deleteOver).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: { params: { axis: "changed-utf8-bytes" } },
        },
      ],
    });
  });
});

describe("replace Source Change lowering", () => {
  test("pins expected hashes to the supplied host values and refuses a stale replace hash", async () => {
    const source = "export const value = 1;\n";
    const hash = await sourceContentHash(ENCODER.encode(source));
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: "value = 1", newText: "value = 2" }],
          },
        ],
      },
      [accepted("src/a.ts", source, hash)],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    const change = result.value.sourceChange.changes[0]!;
    expect(change.operation).toBe("replace-source-unit");
    if (change.operation !== "replace-source-unit") return;
    expect(change.expectedContentHash).toBe(hash);
    expect(DECODER.decode(change.source)).toBe("export const value = 2;\n");
  });
});

describe("replace presence repair feedback", () => {
  test("source_edit orders streaming selectors before files and writes as kind, path, source", () => {
    const unified = sourceTargetToolSpecsV1().find((spec) => spec.name === "source_edit")!;
    const inputSchema = unified.inputSchema as { readonly properties: Record<string, unknown> };
    expect(Object.keys(inputSchema.properties)).toEqual([
      "dryRun",
      "target",
      "basis",
      "mode",
      "metadata",
      "files",
    ]);
    const filesSchema = inputSchema.properties.files as {
      readonly items: {
        readonly oneOf: readonly { readonly properties: Record<string, unknown> }[];
      };
    };
    const writeSchema = filesSchema.items.oneOf.find(
      (arm) => (arm.properties.kind as { readonly const?: unknown }).const === "write",
    );
    expect(writeSchema && Object.keys(writeSchema.properties)).toEqual(["kind", "path", "source"]);
    expect(unified.description).toContain(
      "In development send exact target, optional basis, optional mode, then files; fixed program conversations use their bound target",
    );
  });

  test("served tool descriptions state the write, replace, and delete presence rules", () => {
    const unified = sourceTargetToolSpecsV1().find((spec) => spec.name === "source_edit")!;
    for (const description of [
      unified.description.split("\n")[0]!,
      SOURCE_EDIT_TOOL_SPECS_V1[0]!.description,
    ]) {
      expect(description).toContain(
        "creates an absent file or overwrites an existing file with exactly source",
      );
      expect(description).toContain("oldText must match exactly once");
      expect(description).not.toMatch(/update|kind:"?create/u);
    }
    expect(unified.description).toContain(
      "kind:replace with replacements:[{oldText,newText}] edits an existing file",
    );
    expect(unified.description).toContain("kind:delete requires an existing file");
  });

  test("the former create-existing request lands as whole-file writes, and its retired create spelling is refused", async () => {
    const request = JSON.parse(
      readFileSync(
        new URL("./fixtures/replace-existing-source/request.json", import.meta.url),
        "utf8",
      ),
    ) as {
      readonly files: readonly {
        readonly kind: string;
        readonly path: string;
        readonly source: string;
      }[];
    };
    const source = readFileSync(
      new URL("./fixtures/replace-existing-source/before.tsx.txt", import.meta.url),
      "utf8",
    );
    const bound = Object.freeze([accepted("src/App.tsx", source)]);
    expect(
      await prepare(
        { files: request.files.map((file) => ({ ...file, kind: "create" })) },
        bound,
        AUTHORING_MATCH_INPUTS_V3,
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_INVALID",
          repair: { params: { reason: "request-shape", field: "kind" } },
        },
      ],
    });
    expect(request.files.map((file) => file.kind)).toEqual(["write", "write", "write"]);
    const written = await prepare(request, bound, AUTHORING_MATCH_INPUTS_V3);
    expect(written.ok && written.value.kind).toBe("prepared");
    if (!written.ok || written.value.kind !== "prepared") return;
    expect(written.value.delta.operations.map((row) => [row.operation, row.path])).toEqual([
      ["replace", "src/App.tsx"],
      ["create", "src/operations.tsx"],
      ["create", "src/schema.tsx"],
    ]);
    expect(written.value.delta.operations[0]).toMatchObject({ expectedSourceContentHash: HASH });
    for (const file of request.files) {
      expect(written.value.delta.operations.find((row) => row.path === file.path)).toMatchObject({
        targetSource: file.source,
      });
    }
    expect(bound).toEqual([accepted("src/App.tsx", source)]);
  });

  test("missing replace and delete identify their presence precondition", async () => {
    const replaced = await prepare({
      files: [
        {
          kind: "replace",
          path: "src/missing.ts",
          replacements: [{ oldText: "old", newText: "new" }],
        },
      ],
    });
    expect(replaced).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_PATH_CONFLICT",
          message: expect.stringContaining('Use kind:"write"'),
          repair: { params: { reason: "missing-source", path: "src/missing.ts" } },
        },
      ],
    });
    const removed = await prepare({ files: [{ kind: "delete", path: "src/missing.ts" }] });
    expect(removed).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_SOURCE_PATH_CONFLICT", message: expect.stringContaining("Cannot delete") },
      ],
    });
    expect(removed).not.toHaveProperty("value");
  });
});

describe("explicit literal replace-all", () => {
  const edit = (replacements: readonly unknown[], mode?: string) => ({
    ...(mode === undefined ? {} : { mode }),
    files: [{ kind: "replace", path: "src/a.ts", replacements }],
  });
  test("a positive expected count needs replaceAll true or absent", () => {
    for (const options of [
      { replaceAll: false, expectedMatches: 1 },
      { replaceAll: "true" },
      { replaceAll: true, expectedMatches: 0 },
      { replaceAll: true, expectedMatches: 1.5 },
    ]) {
      expect(
        parseSourceEditRequestV1(edit([{ oldText: "a", newText: "b", ...options }])),
      ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }] });
    }
    const parsed = parseSourceEditRequestV1(
      edit([{ oldText: "a", newText: "b", replaceAll: true, expectedMatches: 2 }]),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok)
      expect(DECODER.decode(parsed.value.canonicalIntent)).toContain('"expectedMatches":2');
    expect(
      parseSourceEditRequestV1(
        edit([{ oldText: "a", newText: "b", replaceAll: false, expectedMatches: 2 }]),
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          message:
            "expectedMatches implies replaceAll:true; drop replaceAll:false or expectedMatches",
          repair: { params: { reason: "request-shape", field: "expectedMatches", index: 0 } },
        },
      ],
    });
  });
  // Sweep8 20261129T101713804Z-44d6bd hand-written.cafe-menu.1 frame 5462: expectedMatches without
  // replaceAll refused, though it has one reading.
  test("expectedMatches without replaceAll means replaceAll, and its count still guards the write", async () => {
    const implied = parseSourceEditRequestV1(
      edit([{ oldText: "x", newText: "y", expectedMatches: 2 }]),
    );
    if (!implied.ok) throw new Error("refused");
    expect(implied.value.files[0]).toMatchObject({
      replacements: [{ oldText: "x", newText: "y", replaceAll: true, expectedMatches: 2 }],
    });
    expect(
      await prepare(edit([{ oldText: "x", newText: "y", expectedMatches: 2 }]), [
        accepted("src/a.ts", "x x"),
      ]),
    ).toMatchObject({
      ok: true,
      value: {
        replacements: [{ matches: 2, changed: 2 }],
        delta: { operations: [{ targetSource: "y y" }] },
      },
    });
    const counted = await prepare(edit([{ oldText: "x", newText: "y", expectedMatches: 3 }]), [
      accepted("src/a.ts", "x x"),
    ]);
    expect(counted).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
          repair: { params: { replaceAll: true, expectedMatches: 3, matches: 2 } },
        },
      ],
    });
  });
  test.each(["ordered", "original"])(
    "%s replaces non-overlapping spans once and reports counts",
    async (mode) => {
      const result = await prepare(
        edit([{ oldText: "aa", newText: "aaa", replaceAll: true, expectedMatches: 2 }], mode),
        [accepted("src/a.ts", "aaaaa")],
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          changedUtf8Bytes: 10,
          delta: { operations: [{ targetSource: "aaaaaaa" }] },
          replacements: [{ path: "src/a.ts", replacement: 0, matches: 2, changed: 2 }],
        },
      });
    },
  );
  test("zero and mismatched counts refuse before any complete change exists", async () => {
    for (const [source, expectedMatches] of [
      ["absent", 2],
      ["x", 2],
      ["x x", 3],
    ] as const) {
      const result = await prepare(
        {
          files: [
            { kind: "write", path: "src/first.ts", source: "first" },
            ...edit([{ oldText: "x", newText: "y", replaceAll: true, expectedMatches }]).files,
          ],
        },
        [accepted("src/a.ts", source)],
        AUTHORING_MATCH_INPUTS_V3,
      );
      expect(result).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
            repair: {
              params: {
                replaceAll: true,
                expectedMatches,
                matches: source === "absent" ? 0 : source === "x" ? 1 : 2,
              },
            },
          },
        ],
      });
      expect(result).not.toHaveProperty("value");
    }
  });
  test("same-text bulk replacement is skipped without checking its count", async () => {
    expect(
      await prepare(edit([{ oldText: "x", newText: "x", replaceAll: true, expectedMatches: 5 }]), [
        accepted("src/a.ts", "x x"),
      ]),
    ).toMatchObject({
      ok: true,
      value: {
        kind: "unchanged",
        changedUtf8Bytes: 0,
        replacements: [{ matches: 0, changed: 0, skipped: "identical" }],
      },
    });
  });
  test("ordered successors can replace bulk-inserted text; original successors cannot", async () => {
    const replacements = [
      { oldText: "a", newText: "b", replaceAll: true, expectedMatches: 2 },
      { oldText: "b", newText: "c", replaceAll: true, expectedMatches: 2 },
    ];
    expect(await prepare(edit(replacements), [accepted("src/a.ts", "a a")])).toMatchObject({
      ok: true,
      value: {
        delta: { operations: [{ targetSource: "c c" }] },
        replacements: [
          { replacement: 0, changed: 2 },
          { replacement: 1, changed: 2 },
        ],
      },
    });
    expect(
      await prepare(edit(replacements, "original"), [accepted("src/a.ts", "a a")]),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
          repair: { params: { replacement: 1, matches: 0 } },
        },
      ],
    });
    expect(
      await prepare(edit([replacements[0], { oldText: "a a", newText: "z" }], "original"), [
        accepted("src/a.ts", "a a"),
      ]),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_REPLACEMENTS_OVERLAP" }] });
  });
  test("counts every replaced span against processed work bounds", async () => {
    const result = await prepare(edit([{ oldText: "x", newText: "yy", replaceAll: true }]), [
      accepted("src/a.ts", "x".repeat(200_000)),
    ]);
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
          repair: {
            params: {
              axis: "changed-utf8-bytes",
              actual: 600_000,
            },
          },
        },
      ],
    });
  });
});

describe("literal ambiguity surrounding excerpts", () => {
  async function ambiguity(
    source: string,
    oldText: string,
    before: readonly { oldText: string; newText: string }[] = [],
  ) {
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [...before, { oldText, newText: "next" }],
          },
        ],
      },
      [accepted("src/a.ts", source)],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (result.ok) throw new Error("expected ambiguity");
    const diagnostic = ownAuthoringDiagnosticV3(result.diagnostics[0]);
    return {
      diagnostic,
      params: diagnostic.repair!.params as unknown as {
        matches: number;
        locations: { line: number; column: number }[];
        omittedLocations: number;
        input: string;
        excerpts: { match: number; contextLines: number; lines: string[]; truncated: boolean }[];
        omittedExcerpts: number;
        indistinguishable: boolean;
      },
    };
  }
  test("shows distinct owners around multi-line spans without repeating their body", async () => {
    const old = "title: string;\nvalue: string;\n";
    const { params } = await ambiguity(
      `function Create() {\n${old}}\n\n\nfunction Edit() {\n${old}}\n`,
      old,
    );
    expect(params).toMatchObject({
      matches: 2,
      input: "working-draft",
      omittedExcerpts: 0,
      indistinguishable: false,
    });
    expect(params.excerpts.map((row) => row.contextLines)).toEqual([2, 2]);
    expect(params.excerpts[0]!.lines.join("\n")).toContain("function Create");
    expect(params.excerpts[1]!.lines.join("\n")).toContain("function Edit");
    for (const row of params.excerpts) {
      expect(row.lines.join("\n")).toContain("match begins");
      expect(row.lines.join("\n")).toContain("match ends");
      expect(row.lines.join("\n")).not.toContain("title: string");
    }
  });
  test("expands duplicate surroundings only until a distinguishing line is visible", async () => {
    const block = (owner: string) =>
      `${owner}\ncommon\ncommon\nMATCH\ncommon\ncommon\ncommon\ncommon\n`;
    const { params } = await ambiguity(block("Create") + block("Edit"), "MATCH");
    expect(params.excerpts.map((row) => row.contextLines)).toEqual([3, 3]);
    expect(params.indistinguishable).toBe(false);
  });
  test("retains ambiguity at eight lines and recommends the enclosing construct", async () => {
    const block = `${"same\n".repeat(12)}MATCH\n${"same\n".repeat(12)}`;
    const { params, diagnostic } = await ambiguity(block + block, "MATCH");
    expect(params.excerpts.map((row) => row.contextLines)).toEqual([8, 8]);
    expect(params.indistinguishable).toBe(true);
    expect(diagnostic.message).toMatch(
      / to change one place, add the same lines of the enclosing code to both oldText and newText \(the excerpts look alike\); to change all 2, /u,
    );
  });
  test("names matches where the starting file has them when no earlier replacement changed them or their excerpts, else in scratch", async () => {
    const far = "before\n\n\n\nMATCH\n\n\n\nEdit\nMATCH\n";
    const moved = await ambiguity(far, "MATCH", [
      { oldText: "before", newText: "new line\nCreate" },
    ]);
    expect(moved.params.input).toBe("working-draft");
    expect(moved.params.locations[0]).toEqual({ line: 5, column: 1 });
    expect(moved.params.excerpts[0]!.lines.join("\n")).not.toContain("Create");
    // The changed line is in the 1st excerpt: the matches are named in scratch.
    const source = "before\nMATCH\n\n\n\nEdit\nMATCH\n";
    const near = await ambiguity(source, "MATCH", [
      { oldText: "before", newText: "new line\nCreate" },
    ]);
    expect(near.params.input).toBe("patch-scratch");
    expect(near.params.locations[0]).toEqual({ line: 3, column: 1 });
    expect(near.params.excerpts[0]!.lines.join("\n")).toContain("Create");
    expect(near.params.excerpts[0]!.lines.join("\n")).not.toContain("before");
    // The 1st replacement made a third match: the matches are named in scratch.
    const made = await ambiguity(source, "MATCH", [
      { oldText: "before", newText: "new line\nMATCH" },
    ]);
    expect(made.params.input).toBe("patch-scratch");
    expect(made.params.locations[0]).toEqual({ line: 2, column: 1 });
    expect(made.params.locations[1]).toEqual({ line: 3, column: 1 });
    expect(made.params.excerpts[0]!.lines.join("\n")).toContain("new line");
  });
  test("crops long Unicode lines near match columns and reports all omissions within wire bounds", async () => {
    const source = Array.from(
      { length: 10 },
      (_, i) => `${"😀".repeat(150)}owner${i} MATCH ${"界".repeat(400)}`,
    ).join("\n");
    const { params } = await ambiguity(source, "MATCH");
    expect(params).toMatchObject({ matches: 10, omittedLocations: 2, omittedExcerpts: 6 });
    expect(params.excerpts).toHaveLength(4);
    expect(params.excerpts.every((row) => row.truncated)).toBe(true);
    expect(params.excerpts[0]!.lines.join("\n")).toContain("owner0");
    expect(params.excerpts.every((row) => row.lines.join("\n").length <= 1000)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(params))).toBeLessThanOrEqual(4096);
  });
});

/**
 * Live-brief source_edit calls (2026-11-27) with their exact replacements: the call's own request
 * and the draft files it was matched against, reconstructed from the run's frames.
 */
describe("trial replacement refusals and skips", () => {
  interface Trial {
    readonly trial: string;
    readonly request: { readonly files: readonly Record<string, unknown>[] };
    readonly draft: readonly { readonly path: string; readonly source: string }[];
    /** The saved files the draft is based on, when the draft differs from them. */
    readonly saved?: readonly { readonly path: string; readonly source: string }[];
  }
  const load = (slug: string): Trial =>
    JSON.parse(
      readFileSync(new URL(`./fixtures/source-edit-trials/${slug}.json`, import.meta.url), "utf8"),
    ) as Trial;
  /** Prepare `request` against `trial`'s draft, with its draft files as match context. */
  async function run(trial: Trial, request: unknown = trial.request, context = true) {
    const parsed = parseSourceEditRequestV1(request);
    if (!parsed.ok) throw new Error(parsed.diagnostics[0].message);
    return prepareParsedSourceEditChangeV1(
      parsed.value,
      trial.draft
        .filter((file) => parsed.value.paths.includes(file.path))
        .map((file) => accepted(file.path, file.source)),
      AUTHORING_MATCH_INPUTS_V3,
      context
        ? ({
            draft: trial.draft,
            ...(trial.saved === undefined ? {} : { saved: trial.saved }),
          } satisfies SourceEditMatchContextV1)
        : undefined,
    );
  }
  async function refusal(trial: Trial, request?: unknown, context?: boolean) {
    const result = await run(trial, request, context);
    if (result.ok) throw new Error("expected a refusal");
    const diagnostic = ownAuthoringDiagnosticV3(result.diagnostics[0]);
    return {
      diagnostic,
      params: diagnostic.repair!.params as Record<string, unknown>,
      /** The replacement each diagnostic names. */
      named: result.diagnostics.map(
        (row) => (row.repair!.params as { readonly replacement: number }).replacement,
      ),
    };
  }
  const target = (result: Awaited<ReturnType<typeof run>>, path: string) => {
    if (!result.ok || result.value.kind !== "prepared") throw new Error("expected a change");
    const row = result.value.delta.operations.find((item) => item.path === path);
    if (row === undefined || row.operation === "delete") throw new Error("expected a written file");
    return row.targetSource;
  };

  /** `trial`'s request with replacement `index` of its only file merged with `change`. */
  const changed = (trial: Trial, index: number, change: Record<string, unknown>) => ({
    files: trial.request.files.map((file, at) =>
      at === 0
        ? {
            ...file,
            replacements: (file.replacements as Record<string, unknown>[]).map((row, i) =>
              i === index ? { ...row, ...change } : row,
            ),
          }
        : file,
    ),
  });

  test("a multi-match refusal names the matches and the exact replaceAll retry, which then applies", async () => {
    // bab75f ask-first.editorial.1 frame 1266: `<A ` → `<a ` matched eight links.
    const trial = load("multi-match-editorial");
    // The 3rd replacement (`</A>`) matches eight places too: one refusal names both.
    const { diagnostic, params, named } = await refusal(trial);
    expect(named).toEqual([1, 2]);
    expect(diagnostic.message).toBe(
      `The 2nd replacement for src/routes/index.tsx: oldText occurs 8 times in the file, at line:column 12:143, 12:245, 12:287, 12:343, 12:393, 12:1003 and 2 more. Nothing was applied. Resend the whole call with all 2 refused replacements fixed: to change one place, add the same text from its excerpt in repair.params.excerpts to both oldText and newText; to change all 8, add "replaceAll": true, "expectedMatches": 8. Check: only the refused replacements change.`,
    );
    expect(params).toMatchObject({ replacement: 1, matches: 8, input: "working-draft" });
    expect(diagnostic.message).not.toContain("patch-scratch");
    // A retry that fixes one of them is refused for the other alone.
    const retry = changed(trial, 1, { replaceAll: true, expectedMatches: 8 });
    const next = await refusal(trial, retry);
    expect(next.named).toEqual([2]);
    expect(next.params).toMatchObject({ replacement: 2, matches: 8 });
    expect(next.diagnostic.message).toContain(`"replaceAll": true, "expectedMatches": 8. Check:`);
    const both = changed({ ...trial, request: retry as Trial["request"] }, 2, {
      replaceAll: true,
      expectedMatches: 8,
    });
    expect(target(await run(trial, both), "src/routes/index.tsx")).not.toMatch(/<A |<\/A>/u);
  });

  test("a replaceAll count mismatch names the count it found", async () => {
    const trial = load("multi-match-editorial");
    const { diagnostic } = await refusal(
      trial,
      changed(trial, 1, { replaceAll: true, expectedMatches: 6 }),
    );
    expect(diagnostic.message).toBe(
      `The 2nd replacement for src/routes/index.tsx: oldText occurs 8 times in the file, not 6, at line:column 12:143, 12:245, 12:287, 12:343, 12:393, 12:1003 and 2 more. Nothing was applied. Resend the whole call with all 2 refused replacements fixed: to change all 8, set "expectedMatches": 8; for fewer, add the same text from their excerpts in repair.params.excerpts to both oldText and newText, and set expectedMatches to the new count. Check: only the refused replacements change.`,
    );
  });

  test("a multi-match refusal says nothing was applied and the whole call goes again, whose retry saves", async () => {
    // ef10bb hand-written.tracker.1 frame 3166: the next calls resent the refused replacement alone
    // with oldText = newText (frame 3251), then the same call (frame 3903).
    const trial = load("multi-match-tracker");
    // Its 3rd and 4th replacements match twice as well: one refusal names all three.
    const { diagnostic, params, named } = await refusal(trial);
    expect(named).toEqual([1, 2, 3]);
    expect(diagnostic.message).toBe(
      `The 2nd replacement for src/operations.ts: oldText occurs 2 times in the file after this call's earlier replacements, at line:column 13:112, 19:125. Nothing was applied. Resend the whole call with all 3 refused replacements fixed: to change one place, add the same text from its excerpt in repair.params.excerpts to both oldText and newText; to change all 2, add "replaceAll": true, "expectedMatches": 2. Check: only the refused replacements change.`,
    );
    expect(params).toMatchObject({ path: "src/operations.ts", replacement: 1, matches: 2 });
    // Its file is the call's 2nd: the 1st file's replacement was not applied either.
    expect(trial.request.files[1]!.path).toBe("src/operations.ts");
    /** The call with replacements `bulk` of src/operations.ts sent as replaceAll for 2. */
    const retry = (...bulk: number[]) => ({
      files: trial.request.files.map((file, at) =>
        at === 1
          ? {
              ...file,
              replacements: (file.replacements as Record<string, unknown>[]).map((row, i) =>
                bulk.includes(i) ? { ...row, replaceAll: true, expectedMatches: 2 } : row,
              ),
            }
          : file,
      ),
    });
    // A retry that fixes only the first is refused for the other two.
    expect((await refusal(trial, retry(1))).named).toEqual([2, 3]);
    const saved = await run(trial, retry(1, 2, 3));
    expect(target(saved, "src/operations.ts").split("insuranceValue: number")).toHaveLength(3);
    expect(target(saved, "src/server/equipment.ts")).toContain("insuranceValue:");
  });

  test("a multi-match refusal fits its bound with long paths and many distant matches", async () => {
    const line = `${"x".repeat(99_990)}MATCH`;
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: `src/${"p".repeat(400)}.ts`,
            replacements: [{ oldText: "MATCH", newText: "next" }],
          },
        ],
      },
      [accepted(`src/${"p".repeat(400)}.ts`, `${Array(12).fill(line).join("\n")}\n`)],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (result.ok) throw new Error("expected a refusal");
    const { message } = ownAuthoringDiagnosticV3(result.diagnostics[0]);
    // The path outweighs the locations, which stay in repair.params.locations; this one is too long.
    expect(message).toMatch(/^The 1st replacement: oldText occurs 12 times in the file\. Nothing/u);
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(512);
    // The longest count a replaceAll can expect, 100,000 matches from line 100,001 at column
    // 100,001: the message names no location; they stay in repair.params.locations.
    const far = `${"\n".repeat(100_000)}${`${"x".repeat(100_000)}MATCH\n`.repeat(4)}${"MATCH\n".repeat(99_996)}`;
    const bulk = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: `src/${"p".repeat(400)}.ts`,
            replacements: [
              {
                oldText: "MATCH",
                newText: "next",
                replaceAll: true,
                expectedMatches: Number.MAX_SAFE_INTEGER,
              },
            ],
          },
        ],
      },
      [accepted(`src/${"p".repeat(400)}.ts`, far)],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (bulk.ok) throw new Error("expected a refusal");
    const owned = ownAuthoringDiagnosticV3(bulk.diagnostics[0]);
    expect(owned.repair!.params).toMatchObject({
      matches: 100_000,
      locations: expect.arrayContaining([{ line: 100_001, column: 100_001 }]),
    });
    expect(owned.message).toMatch(
      /^The 1st replacement: oldText occurs 100000 times in the file, not 9007199254740991\. Nothing/u,
    );
    expect(Buffer.byteLength(owned.message)).toBeLessThanOrEqual(512);
  });

  test("a zero-match refusal names the draft file that holds the oldText", async () => {
    // ee94d6 hand-written.support-dashboard.1 frame 3815: the select lives in src/operations.ts.
    const trial = load("zero-match-wrong-file");
    const { diagnostic, params } = await refusal(trial);
    expect(diagnostic.message).toMatch(
      /^The 1st replacement for src\/routes\/index\.tsx: oldText is not in the file\. src\/operations\.ts holds this oldText\. If you meant that file, send this replacement again under its path\. Its closest text starts on line \d+; /u,
    );
    expect(params).toMatchObject({ matches: 0, elsewhere: "src/operations.ts" });
    expect(params.lines).toBeDefined();
    // The named write applies.
    const files = trial.request.files.map((file) =>
      file.path === "src/routes/index.tsx" ? { ...file, path: "src/operations.ts" } : file,
    );
    expect(target(await run(trial, { files }), "src/operations.ts")).toContain(
      "status:true,resolvedAt:true,createdAt:true",
    );
    // Without the draft context only this file is known: no path is named.
    const bare = await refusal(trial, undefined, false);
    expect(bare.params).not.toHaveProperty("elsewhere");
  });

  test("a zero-match refusal names another file only when one file holds the oldText the call never had", async () => {
    const draft = (files: Record<string, string>): Trial => ({
      trial: "counterexample",
      request: { files: [] },
      draft: Object.entries(files).map(([path, source]) => ({ path, source })),
    });
    const edit = (replacements: unknown[]) => ({
      files: [{ kind: "replace", path: "src/p.ts", replacements }],
    });
    // Two other files hold it: neither is named, and the file's lines are shown.
    const several = await refusal(
      draft({
        "src/p.ts": "nothing\n",
        "src/q.ts": "export const x = 1;\n",
        "src/r.ts": "export const x = 1;\n",
      }),
      edit([{ oldText: "export const x = 1;", newText: "export const x = 2;" }]),
    );
    expect(several.params).not.toHaveProperty("elsewhere");
    expect(several.params.lines).toEqual(["1\tnothing"]);
    // The call's starting text held it and its 1st replacement changed it: that is named, not q.ts.
    const changedEarlier = await refusal(
      draft({ "src/p.ts": "const a = 1;\nconst b = a;\n", "src/q.ts": "const a = 1;\n" }),
      edit([
        { oldText: "const a = 1;", newText: "const a = 2;" },
        { oldText: "const a = 1;", newText: "const a = 3;" },
      ]),
    );
    expect(changedEarlier.params).toMatchObject({ replacement: 1, matches: 0, changedBy: 0 });
    expect(changedEarlier.params).not.toHaveProperty("elsewhere");
    expect(changedEarlier.diagnostic.message).toMatch(
      /^The 2nd replacement for src\/p\.ts: oldText is not in the file after this call's earlier replacements\. The 1st replacement changed it\. repair\.params\.lines holds the whole file, numbered\./u,
    );
    expect(changedEarlier.params.lines).toEqual(["1\tconst a = 2;", "2\tconst b = a;"]);
  });

  test("a zero-match refusal shows a short file whole", async () => {
    // bab75f hand-written.stargazing.1 frame 1867: oldText was the prompt's copy of app-config.ts.
    const trial = load("zero-match-stale-copy");
    const { diagnostic, params } = await refusal(trial);
    expect(diagnostic.message).toBe(
      "The 1st replacement for src/app-config.ts: oldText is not in the file. repair.params.lines holds the whole file, numbered. Copy oldText from these lines, leaving out the line number and tab that start each one.",
    );
    expect(params.lines).toEqual([
      '1\timport type { AppConfig } from "karst/catalog";',
      "2\t",
      "3\texport const app: AppConfig = {",
      '4\t  name: "Acme Observatory",',
      '5\t  description: "Join a friendly Bristol community stargazing club for practical, welcoming nights under the stars.",',
      '6\t  navLayout: "header",',
      "7\t};",
    ]);
    // ee94d6 hand-written.support-dashboard.1 frame 1940: the text was in the draft discard_draft dropped.
    const discarded = await refusal(load("zero-match-after-discard"));
    expect(discarded.params.lines).toEqual([
      "1\texport default function Home() {",
      '2\t  return <main class="min-h-screen" />;',
      "3\t}",
    ]);
  });

  test("a zero-match refusal in a long file shows the lines around its closest text", async () => {
    // Frame 1940's stale Select against the dashboard draft the call before the discard wrote.
    const stale = load("zero-match-after-discard");
    const trial = { ...load("zero-match-wrong-file"), request: stale.request };
    const { diagnostic, params } = await refusal(trial);
    expect(diagnostic.message).toBe(
      "The 1st replacement for src/routes/index.tsx: oldText is not in the file. Its closest text starts on line 8; repair.params.lines holds the lines around it. Copy oldText from these lines, leaving out the line number and tab that start each one.",
    );
    // Its longest shared span, ` value={priority()} onChange={`, sits on line 8: three lines each side.
    const lines = params.lines as string[];
    expect(lines.map((line) => line.split("\t")[0])).toEqual(["5", "6", "7", "8", "9", "10", "11"]);
    expect(lines[3]).toContain(
      '<select class="border border-input bg-background p-2" value={priority()} onChange={e=>setPriority(',
    );
    expect(lines.filter((line) => line.includes("…"))).toHaveLength(5);
    expect(Buffer.byteLength(JSON.stringify(params))).toBeLessThanOrEqual(4096);
  });

  test("a zero-match refusal whose closest text spans many lines shows its first 40", async () => {
    const rows = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");
    const result = await prepare(
      {
        files: [
          {
            kind: "replace",
            path: "src/a.ts",
            replacements: [{ oldText: `${rows(50)}\nline gone`, newText: "next" }],
          },
        ],
      },
      [accepted("src/a.ts", `${rows(60)}\n`)],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (result.ok) throw new Error("expected a refusal");
    const params = ownAuthoringDiagnosticV3(result.diagnostics[0]).repair!.params;
    expect(params.lines).toHaveLength(40);
    expect((params.lines as string[])[0]).toBe("1\tline 0");
  });

  test("a zero-match refusal looks for closest text in the first 4,096 characters of oldText", async () => {
    // Sixty lines, so the file is not shown whole; the shared line sits past the probe.
    const source = `${Array.from({ length: 60 }, (_, i) => `row ${i}`).join("\n")}\nconst shared = 1;\n`;
    const refuse = async (oldText: string) => {
      const result = await prepare(
        {
          files: [{ kind: "replace", path: "src/a.ts", replacements: [{ oldText, newText: "x" }] }],
        },
        [accepted("src/a.ts", source)],
        AUTHORING_MATCH_INPUTS_V3,
      );
      if (result.ok) throw new Error("expected a refusal");
      return ownAuthoringDiagnosticV3(result.diagnostics[0]).repair!.params;
    };
    const filler = "~".repeat(4_096);
    expect((await refuse(`const shared = 1;${filler}`)).lines).toBeDefined();
    expect(await refuse(`${filler}const shared = 1;`)).not.toHaveProperty("lines");
  });

  test("a replacement an earlier one of the call already rewrote is skipped, with a notice", async () => {
    // 6cf4c5 templates-first.volunteer-rota.1 frame 1595: the 2nd replacement rewrote the only </Link>.
    const trial = load("skip-rewritten-volunteer-rota");
    const result = await run(trial);
    if (!result.ok) throw new Error(result.diagnostics[0].message);
    const source = target(result, "src/routes/index.tsx");
    expect(source).not.toMatch(/Link/u);
    expect(source).toContain('<a class="font-medium text-primary underline" href="/volunteers">');
    expect(result.value.replacements).toEqual([
      { path: "src/routes/index.tsx", replacement: 0, matches: 1, changed: 1 },
      { path: "src/routes/index.tsx", replacement: 1, matches: 1, changed: 1 },
      {
        path: "src/routes/index.tsx",
        replacement: 2,
        matches: 0,
        changed: 0,
        skipped: "rewritten",
        by: 1,
      },
    ]);
    expect(replacementSkipNoticesV1(trial.request, result.value.replacements)).toEqual([
      {
        code: "KST_REPLACEMENT_SKIPPED",
        fault: "user",
        file: "src/routes/index.tsx",
        message: `Skipped the 3rd replacement for src/routes/index.tsx: the 2nd replacement already rewrote the only "</Link>", and its newText holds "</a>". The rest of this call was applied. If you meant another place, read the file with source_read and send that edit again.`,
        repair: {
          id: "check-skipped-replacement",
          params: { path: "src/routes/index.tsx", replacement: 2, reason: "rewritten", by: 1 },
        },
      },
    ]);
    // Its newText is not what the earlier replacement wrote: two readings, so it refuses.
    expect(
      await refusalCode(
        changed(trial, 2, { newText: "</b>" }),
        trial.draft.map((file) => accepted(file.path, file.source)),
      ),
    ).toBe("KST_REPLACEMENT_MATCH_COUNT_MISMATCH");
    // Original mode matches each replacement in the starting text, where the spans overlap.
    expect((await refusal(trial, { mode: "original", ...trial.request })).diagnostic.code).toBe(
      "KST_REPLACEMENTS_OVERLAP",
    );
  });

  test("a rewritten skip needs its newText where its oldText sat in the earlier newText", async () => {
    /** What happens to the 2nd replacement of `[first, second]` against `source`. */
    const second = async (source: string, first: unknown, then: Record<string, unknown>) => {
      const result = await run(
        { trial: "counterexample", request: { files: [] }, draft: [{ path: "src/x.ts", source }] },
        { files: [{ kind: "replace", path: "src/x.ts", replacements: [first, then] }] },
      );
      if (!result.ok) return result.diagnostics[0].code;
      return result.value.replacements[1]!.skipped ?? null;
    };
    const refused = "KST_REPLACEMENT_MATCH_COUNT_MISMATCH";
    const css = ".a {\nwidth: 10px;\nheight: 10px;\n}\n";
    const sizes = { oldText: "width: 10px;\nheight: 10px;", newText: "width: 20px;\nheight: 5px;" };
    const cases: readonly [string, unknown, Record<string, unknown>, string | null][] = [
      // `20px;` occurs in the 1st newText, but not where `height: 10px;` was.
      [css, sizes, { oldText: "height: 10px;", newText: "20px;" }, refused],
      // Kept text up to the span's start or end, then this newText, then the match's next character.
      [css, sizes, { oldText: "width: 10px;", newText: "width: 20px;" }, "rewritten"],
      [css, sizes, { oldText: "height: 10px;", newText: "height: 5px;" }, "rewritten"],
      // An empty newText has no text to find there.
      [css, sizes, { oldText: "height: 10px;", newText: "" }, refused],
      // A prefix of the earlier newText is not the change: it wrote `25`, not `2`.
      [
        "const limit = 10;\n",
        { oldText: "const limit = 10;", newText: "const limit = 25;" },
        { oldText: "limit = 10", newText: "limit = 2" },
        refused,
      ],
      // `<a` begins `<article>`, which is not a link.
      [
        '<Link href="/">Home</Link>\n',
        { oldText: '<Link href="/">Home</Link>', newText: "<article>Home</article>" },
        { oldText: "<Link", newText: "<a" },
        refused,
      ],
      // A suffix of the earlier newText is not the change: it wrote `* 12;`, not `2;`.
      [
        "total = price * 2;\n",
        { oldText: "total = price * 2;", newText: "total = price * 12;" },
        { oldText: "* 2;", newText: "2;" },
        refused,
      ],
      [
        "<Link>Home</Link>\n",
        { oldText: "<Link>", newText: "<a>" },
        { oldText: "<Link", newText: "<a" },
        "rewritten",
      ],
      // Both matches in one span, one anchored at each end.
      [
        "x = f(a) + f(a);\n",
        { oldText: "f(a) + f(a)", newText: "g(b) + g(b)" },
        { oldText: "f(a)", newText: "g(b)", replaceAll: true, expectedMatches: 2 },
        "rewritten",
      ],
    ];
    for (const [source, first, then, expected] of cases)
      expect([then, await second(source, first, then)]).toEqual([then, expected]);
    // Two matches read "both"; more read "all N".
    const notice = (expectedMatches: number) =>
      replacementSkipNoticesV1(
        {
          files: [
            {
              kind: "replace",
              path: "src/x.ts",
              replacements: [
                { oldText: "f(a) + f(a)", newText: "g(b) + g(b)" },
                { oldText: "f(a)", newText: "g(b)", replaceAll: true, expectedMatches },
              ],
            },
          ],
        },
        [
          { path: "src/x.ts", replacement: 0, matches: 1, changed: 1 },
          { path: "src/x.ts", replacement: 1, matches: 0, changed: 0, skipped: "rewritten", by: 0 },
        ],
      )[0]!.message;
    expect(notice(2)).toContain(`the 1st replacement already rewrote both "f(a)"`);
    expect(notice(3)).toContain(`the 1st replacement already rewrote all 3 "f(a)"`);
  });

  test("a replacement whose oldText the draft no longer holds refuses, even when it holds the newText", async () => {
    // 6cf4c5 ask-first.recipe-box.1 frame 2522: frame 2390 had drafted both bulk replacements, but
    // counted text cannot tell that from a typo, a new file or a substring, so it refuses. Its five
    // lines are too long to show whole, and `<A` is too short to have a closest text.
    const trial = load("zero-match-recipe-box");
    const { diagnostic, params, named } = await refusal(trial);
    expect(params).toMatchObject({ replacement: 1, matches: 0 });
    // Its 3rd replacement (`</A>`) matches nothing either: one refusal names both.
    expect(named).toEqual([1, 2]);
    expect(diagnostic.message).toMatch(
      /Read it with source_read and copy oldText from it\. Nothing was applied; resend the whole call with all 2 refused replacements fixed\.$/u,
    );
    // Each case's draft holds the newText as often as the replacement asks, without holding its change.
    const cases: readonly [Record<string, string>, unknown[]][] = [
      // A new file whose oldText is a typo of text that already holds the newText.
      [
        { "src/card.tsx": '<div class="mt-4">A</div>\n<div class="mt-6">B</div>\n' },
        [{ oldText: 'class="mt-2"', newText: 'class="mt-4"' }],
      ],
      // A drafted edit changed the saved `mt-2` to `mt-3` and added one unrelated `mt-4`.
      [
        { "src/card.tsx": '<div class="mt-3">X</div>\n<p class="mt-4">new</p>\n' },
        [{ oldText: 'class="mt-2"', newText: 'class="mt-4"' }],
      ],
      // The saved `<A` links became buttons; `<a` counts inside `<aside>`.
      [
        { "src/a.tsx": "<nav><button>Home</button></nav>\n<aside>x</aside>\n" },
        [{ oldText: "<A", newText: "<a" }],
      ],
      // The saved `red` was drafted to `blue`, which the 1st replacement rewrites to `green`.
      [
        { "src/t.ts": 'const theme = "blue";\n' },
        [
          { oldText: 'theme = "blue"', newText: 'theme = "green"' },
          { oldText: 'theme = "red"', newText: 'theme = "blue"' },
        ],
      ],
    ];
    for (const [draft, replacements] of cases) {
      const path = Object.keys(draft)[0]!;
      const { diagnostic, params: shown } = await refusal(
        {
          trial: "counterexample",
          request: { files: [] },
          draft: [{ path, source: draft[path]! }],
        },
        { files: [{ kind: "replace", path, replacements }] },
      );
      expect(diagnostic.code).toBe("KST_REPLACEMENT_MATCH_COUNT_MISMATCH");
      expect(shown).toMatchObject({ matches: 0, replacement: replacements.length - 1 });
      expect(shown.lines).toBeDefined();
    }
  });

  test("a same-text replacement is skipped and the rest of the call applies, with a notice", async () => {
    // ee94d6 hand-written.cafe-menu.1 frame 2621: admin.tsx's 1st replacement matched twice and changed nothing.
    const trial = load("skip-identical-cafe-menu");
    const result = await run(trial);
    if (!result.ok) throw new Error(result.diagnostics[0].message);
    expect(target(result, "src/routes/admin.tsx")).toContain(
      "[vegan,setVegan]=createSignal(false);",
    );
    expect(result.value.replacements.filter((row) => row.skipped !== undefined)).toEqual([
      {
        path: "src/routes/admin.tsx",
        replacement: 0,
        matches: 0,
        changed: 0,
        skipped: "identical",
      },
    ]);
    expect(replacementSkipNoticesV1(trial.request, result.value.replacements)).toEqual([
      {
        code: "KST_REPLACEMENT_SKIPPED",
        fault: "user",
        file: "src/routes/admin.tsx",
        message:
          "Skipped the 1st replacement for src/routes/admin.tsx: its oldText equals its newText, so it changes nothing. The rest of this call was applied.",
        repair: {
          id: "check-skipped-replacement",
          params: { path: "src/routes/admin.tsx", replacement: 0, reason: "identical" },
        },
      },
    ]);
  });

  test("the same replacement sent once per match changes every match as one replaceAll, with a notice", async () => {
    // ef10bb hand-written.cafe-menu.1 frame 3618: two copies of one edit for its two matches.
    const trial = load("merge-repeated-cafe-menu");
    const result = await run(trial);
    if (!result.ok) throw new Error(result.diagnostics[0].message);
    const source = target(result, "src/operations.ts");
    expect(source).not.toContain("vegan:boolean=false");
    expect(source.split("description:string,vegan:boolean)")).toHaveLength(3);
    expect(target(result, "src/routes/admin.tsx")).toContain("desc(),false)");
    expect(result.value.replacements.slice(0, 2)).toEqual([
      { path: "src/operations.ts", replacement: 0, matches: 2, changed: 2 },
      {
        path: "src/operations.ts",
        replacement: 1,
        matches: 0,
        changed: 0,
        skipped: "merged",
        by: 0,
      },
    ]);
    expect(replacementSkipNoticesV1(trial.request, result.value.replacements)).toEqual([
      {
        code: "KST_REPLACEMENT_SKIPPED",
        fault: "user",
        file: "src/operations.ts",
        message:
          'Applied the 1st and 2nd replacements for src/operations.ts as one replaceAll: they are copies of one edit, and its oldText "description:string,vegan:boolean=false" occurs 2 times, so each copy changed one place. The rest of this call was applied. If you meant fewer places, read the file with source_read and change the others back.',
        repair: {
          id: "check-skipped-replacement",
          params: { path: "src/operations.ts", replacement: 1, reason: "merged", by: 0 },
        },
      },
    ]);
    // Three copies name all three; alone in the call, nothing else changed.
    const copy = { oldText: "f(a)", newText: "g(b)" };
    const three = {
      files: [{ kind: "replace", path: "src/x.ts", replacements: [copy, copy, copy] }],
    };
    const thrice = await run(
      {
        trial: "counterexample",
        request: { files: [] },
        draft: [{ path: "src/x.ts", source: "f(a) f(a) f(a)\n" }],
      },
      three,
    );
    if (!thrice.ok) throw new Error(thrice.diagnostics[0].message);
    expect(target(thrice, "src/x.ts")).toBe("g(b) g(b) g(b)\n");
    expect(
      replacementSkipNoticesV1(three, thrice.value.replacements).map((row) => row.message),
    ).toEqual([
      'Applied the 1st, 2nd and 3rd replacements for src/x.ts as one replaceAll: they are copies of one edit, and its oldText "f(a)" occurs 3 times, so each copy changed one place. Nothing else changed. If you meant fewer places, read the file with source_read and change the others back.',
    ]);
  });

  test("copies that do not make one replaceAll still refuse", async () => {
    const trial = load("merge-repeated-cafe-menu");
    const operations = trial.request.files[0]!;
    const copy = (operations.replacements as Record<string, unknown>[])[0]!;
    const withOperations = (replacements: unknown[], mode?: string) => ({
      ...(mode === undefined ? {} : { mode }),
      files: [{ ...operations, replacements }, ...trial.request.files.slice(1)],
    });
    const refused = async (request: unknown) => {
      const { params } = await refusal(trial, request);
      return [params.replacement, params.matches];
    };
    // Three copies for two matches.
    expect(await refused(withOperations([copy, copy, copy]))).toEqual([0, 2]);
    // The copies differ in newText.
    expect(await refused(withOperations([copy, { ...copy, newText: "vegan" }]))).toEqual([0, 2]);
    // Original mode matches each copy against the starting text.
    expect(await refused(withOperations([copy, copy], "original"))).toEqual([0, 2]);
    // Another replacement between the copies.
    expect(
      await refused(
        withOperations([
          copy,
          { oldText: "isCategory", newText: "isKind", replaceAll: true },
          copy,
        ]),
      ),
    ).toEqual([0, 2]);
    /** Whether `copies` copies of `edit` against `source` refuse. */
    const refuses = async (source: string, edit: Record<string, string>, copies: number) => {
      const result = await run(
        { trial: "counterexample", request: { files: [] }, draft: [{ path: "src/x.ts", source }] },
        {
          files: [{ kind: "replace", path: "src/x.ts", replacements: Array(copies).fill(edit) }],
        },
      );
      return !result.ok;
    };
    // Overlapping matches: `aa` occurs twice in `aaa`, but a replaceAll changes one.
    expect(await refuses("aaa\n", { oldText: "aa", newText: "b" }, 2)).toBe(true);
    // Fewer copies than matches.
    expect(await refuses("f(a) f(a) f(a)\n", { oldText: "f(a)", newText: "g(b)" }, 2)).toBe(true);
    // A newText that holds the oldText again: two copies may mean `((x)) x`.
    expect(await refuses("x x\n", { oldText: "x", newText: "(x)" }, 2)).toBe(true);
    // A replaceAll that makes a new match across a boundary: `ab` → `a` in `aabb` gives `ab`.
    expect(await refuses("aabb ab\n", { oldText: "ab", newText: "a" }, 2)).toBe(true);
  });

  test("a replacement an earlier edit of the draft already made in place is skipped, with a notice", async () => {
    // ef10bb hand-written.cafe-menu.1 frame 4043: frame 3361 had drafted this <h3> change; the next
    // call (frame 4325) dropped it after a source_read.
    const trial = load("skip-drafted-cafe-menu");
    const result = await run(trial);
    if (!result.ok || result.value.kind !== "prepared") throw new Error("expected a change");
    expect(target(result, "src/routes/admin.tsx")).toContain("d,item.vegan===true)");
    expect(result.value.delta.operations.map((row) => row.path)).toEqual([
      "src/operations.ts",
      "src/routes/admin.tsx",
    ]);
    expect(result.value.replacements.filter((row) => row.skipped !== undefined)).toEqual([
      { path: "src/routes/index.tsx", replacement: 0, matches: 0, changed: 0, skipped: "drafted" },
    ]);
    expect(replacementSkipNoticesV1(trial.request, result.value.replacements)).toEqual([
      {
        code: "KST_REPLACEMENT_SKIPPED",
        fault: "user",
        file: "src/routes/index.tsx",
        message:
          'Skipped the 1st replacement for src/routes/index.tsx: the saved file held its oldText "<h3 class=\\"font-medium\\">{item.name}</h3>" where this draft already holds its newText "<h3 class=\\"font-medium\\">{item.name}{item…", so it changes nothing. The rest of this call was applied. If the file does not hold what you meant, read it with source_read and copy oldText from it.',
        repair: {
          id: "check-skipped-replacement",
          params: { path: "src/routes/index.tsx", replacement: 0, reason: "drafted" },
        },
      },
    ]);
    // Without the saved files (a draft that is the saved revision) it refuses.
    const { saved: _saved, ...unsaved } = trial;
    expect((await refusal(unsaved)).params).toMatchObject({
      path: "src/routes/index.tsx",
      matches: 0,
    });
    // Original mode refuses, as for `rewritten`.
    expect((await refusal(trial, { mode: "original", ...trial.request })).params).toMatchObject({
      path: "src/routes/index.tsx",
      matches: 0,
    });
  });

  test("a drafted skip needs the saved oldText's place, anchored at both edges, to hold the newText", async () => {
    /** The refusal code of `replacements` for src/x.ts, or its last row's skip. */
    const outcome = async (saved: string, draft: string, replacements: unknown[]) => {
      const result = await run(
        {
          trial: "counterexample",
          request: { files: [] },
          draft: [{ path: "src/x.ts", source: draft }],
          saved: [{ path: "src/x.ts", source: saved }],
        },
        { files: [{ kind: "replace", path: "src/x.ts", replacements }] },
      );
      if (!result.ok) return result.diagnostics[0].code;
      return result.value.replacements.at(-1)!.skipped ?? null;
    };
    const refused = "KST_REPLACEMENT_MATCH_COUNT_MISMATCH";
    const pad = "/* the block around the site */ ";
    const cases: readonly [string, string, unknown[], string | null][] = [
      // The draft made it in place.
      [
        `${pad}x = 1;${pad}\n`,
        `${pad}x = 2;${pad}\n`,
        [{ oldText: "x = 1;", newText: "x = 2;" }],
        "drafted",
      ],
      // Each of a replaceAll's places.
      [
        `${pad}f(a)${pad}g(a)${pad}`,
        `${pad}f(b)${pad}g(b)${pad}`,
        [{ oldText: "(a)", newText: "(b)", replaceAll: true, expectedMatches: 2 }],
        "drafted",
      ],
      // At the file's edges the draft's text starts or ends there too.
      ["x = 1;\n", "x = 2;\n", [{ oldText: "x = 1;", newText: "x = 2;" }], "drafted"],
      ["x = 1;\n", "// x = 2;\n", [{ oldText: "x = 1;", newText: "x = 2;" }], refused],
      // A typo: the saved file never held the oldText.
      [
        `${pad}x = 1;${pad}`,
        `${pad}x = 2;${pad}`,
        [{ oldText: "x = 1 ;", newText: "x = 2;" }],
        refused,
      ],
      // A new file: nothing saved holds it.
      ["", "x = 2;\n", [{ oldText: "x = 1;", newText: "x = 2;" }], refused],
      // The saved `<A` link became a button; `<a` counts inside `<aside>`.
      [
        '<nav><A href="/">Home</A></nav>\n<aside>x</aside>\n',
        "<nav><button>Home</button></nav>\n<aside>x</aside>\n",
        [{ oldText: "<A", newText: "<a" }],
        refused,
      ],
      // Text next to the place changed too, so its edges no longer match.
      [
        "<h3>{item.name}</h3><p>{item.price}</p>\n",
        "<h3>{item.name}!</h3><p>{item.cost}</p>\n",
        [{ oldText: "{item.name}</h3>", newText: "{item.name}!</h3>" }],
        refused,
      ],
      // The saved `red` was drafted to `blue`, which the 1st replacement rewrites to `green`.
      [
        'const theme = "red";\n',
        'const theme = "blue";\n',
        [
          { oldText: 'theme = "blue"', newText: 'theme = "green"' },
          { oldText: 'theme = "red"', newText: 'theme = "blue"' },
        ],
        refused,
      ],
      // The saved file already held the newText in the same surroundings elsewhere; the draft
      // changed the oldText's place to something else.
      [
        `${pad}${pad}OLD${pad}${pad}NEW${pad}${pad}`,
        `${pad}${pad}ZZZ${pad}${pad}NEW${pad}${pad}`,
        [{ oldText: "OLD", newText: "NEW" }],
        refused,
      ],
      // The saved oldText's place, twice in the draft.
      [
        `${pad}x = 1;${pad}`,
        `${pad}x = 2;${pad}${pad}x = 2;${pad}`,
        [{ oldText: "x = 1;", newText: "x = 2;" }],
        refused,
      ],
      // An empty newText has no text to find there.
      [`${pad}x = 1;${pad}`, `${pad}${pad}`, [{ oldText: "x = 1;", newText: "" }], refused],
      // A replaceAll without expectedMatches: every saved place.
      [
        `${pad}f(a)${pad}g(a)${pad}`,
        `${pad}f(b)${pad}g(b)${pad}`,
        [{ oldText: "(a)", newText: "(b)", replaceAll: true }],
        "drafted",
      ],
      // A run of spaces before the place: `  bar();` would sit two columns right of the draft's.
      [
        `${" ".repeat(40)}foo();\n`,
        `${" ".repeat(40)}bar();\n`,
        [{ oldText: "foo();", newText: "  bar();" }],
        refused,
      ],
      // A run of dashes: `--XY` after `-AB`'s 39 dashes makes 41, the draft has 40.
      [
        `${"-".repeat(40)}AB;\n`,
        `${"-".repeat(40)}XY;\n`,
        [{ oldText: "-AB", newText: "--XY" }],
        refused,
      ],
      // The same after the place.
      [
        `x = 1;${" ".repeat(40)}\n`,
        `x = 2;${" ".repeat(40)}\n`,
        [{ oldText: "x = 1;", newText: "x = 2;  " }],
        refused,
      ],
      // An edge cut short by the file's start is that whole side too: `--XY` after `-AB`'s three
      // dashes makes five, the draft has three.
      [`----AB;${pad}`, `---XY;${pad}`, [{ oldText: "-AB", newText: "--XY" }], refused],
      // An edge cut short by the file's end is that whole side, so its repeats cannot shift it.
      [
        "a = 1;\nb = 2;\n",
        "a = 9;\nb = 2;\n",
        [{ oldText: "a = 1;", newText: "a = 9;" }],
        "drafted",
      ],
      // The draft never changed the file: this call's 1st replacement changed the place.
      [
        `${pad}x = 1;${pad}`,
        `${pad}x = 1;${pad}`,
        [
          { oldText: "= 1", newText: "= 2" },
          { oldText: "x = 1;", newText: "x = 2;" },
        ],
        refused,
      ],
    ];
    for (const [saved, draft, replacements, expected] of cases)
      expect([replacements, await outcome(saved, draft, replacements)]).toEqual([
        replacements,
        expected,
      ]);
  });
});
