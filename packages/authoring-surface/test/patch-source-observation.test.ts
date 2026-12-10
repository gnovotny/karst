import { sourceContentHash } from "@karst/nf-transform";
import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import {
  PATCH_LIMITS_V1,
  type ListSourceResultV1,
  type ReadSourceResultV1,
  type SearchSourceResultV1,
} from "../src/agent-protocol-patch";
import {
  PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1,
  createPatchSourceObservationToolsV1,
  readSourceFromAcceptedSnapshotV1,
  type PatchSourceObservationMcpResultV1,
} from "../src/patch-source-observation";
import type { ProtocolHost } from "../src/final-protocol-host";
import type { AcceptedSourceSnapshotV1 } from "@karst/authoring/project-authoring-wire";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { canonicalJson, AUTHORING_RESULT_LIMITS_V2 } from "../src/authoring-results-v2.js";
import { modelToolContentV1 } from "../src/model-tool-text.js";
import { createSourceTargetToolSurfaceV1 } from "../src/source-target-tools.js";
import { nfLineDiffHunksV1, renderNfModuleHunksV1 } from "@karst/nf-transform/nf-operations";

const encoder = new TextEncoder();

interface FixtureFile {
  readonly path: string;
  readonly source: string;
}

async function acceptedSnapshot(
  files: readonly FixtureFile[],
  seq = 4,
  headOverrides: Partial<ProjectSnapshotV3["head"]> = {},
): Promise<AcceptedSourceSnapshotV1> {
  const head = Object.freeze({
    sessionId: "patch-observation-session",
    walEpoch: "patch-observation-epoch",
    seq,
    projectId: hashCanonicalId("npr2_b3:", encoder.encode(`patch-observation-project-${seq}`)),
    ...headOverrides,
  });
  return Object.freeze({
    revision: 1 as const,
    snapshot: Object.freeze({
      revision: 3 as const,
      accepted: Object.freeze({
        acceptedRevisionId: hashCanonicalId("apr2_b3:", encoder.encode(`revision-${seq}`)),
        acceptedRecordId: hashCanonicalId("aprr3_b3:", encoder.encode(`record-${seq}`)),
      }),
      head,
      derivationContextId: hashCanonicalId("dc1_b3:", encoder.encode(`context-${seq}`)),
    }),
    files: Object.freeze(
      await Promise.all(
        files.map(async (file) => {
          const bytes = encoder.encode(file.source);
          return Object.freeze({
            path: file.path,
            bytes,
            contentHash: await sourceContentHash(bytes),
          });
        }),
      ),
    ),
  });
}

function hostFor(initial: AcceptedSourceSnapshotV1): {
  readonly host: ProtocolHost;
  current: AcceptedSourceSnapshotV1;
  drop(snapshot: AcceptedSourceSnapshotV1): void;
  readonly reads: { readonly kind: "accepted-source.snapshot" }[];
} {
  const reads: { readonly kind: "accepted-source.snapshot" }[] = [];
  const state = { current: initial, retained: [initial] };
  const host: ProtocolHost = {
    async acceptedSource(selector) {
      reads.push({ kind: "accepted-source.snapshot" });
      if (selector === undefined) return state.current;
      return (
        state.retained.find(
          (candidate) => JSON.stringify(candidate.snapshot) === JSON.stringify(selector),
        ) ?? null
      );
    },
  };
  return {
    host,
    reads,
    get current() {
      return state.current;
    },
    set current(next: AcceptedSourceSnapshotV1) {
      state.current = next;
      state.retained.push(next);
    },
    drop(snapshot) {
      state.retained = state.retained.filter((candidate) => candidate !== snapshot);
    },
  };
}

function publicHead(snapshot: AcceptedSourceSnapshotV1) {
  return Object.freeze({
    sessionId: snapshot.snapshot.head.sessionId,
    walEpoch: snapshot.snapshot.head.walEpoch,
    seq: snapshot.snapshot.head.seq,
    normalizedProjectId: snapshot.snapshot.head.projectId,
  });
}

async function callTool<T>(
  tools: ReturnType<typeof createPatchSourceObservationToolsV1>,
  name: "source_list" | "source_read" | "source_search",
  args: Record<string, unknown>,
): Promise<{ readonly result: T; readonly response: PatchSourceObservationMcpResultV1 }> {
  const response = await tools[name](args);
  return {
    response,
    result: JSON.parse(response.content[0].text) as T,
  };
}

function completeMcpResultBytes(response: PatchSourceObservationMcpResultV1): number {
  const text = response.content[0]!.text;
  return encoder.encode(`{"content":[{"type":"text","text":${JSON.stringify(text)}}]}`).byteLength;
}

function expectCompleteMcpResultBound(response: PatchSourceObservationMcpResultV1): void {
  expect(completeMcpResultBytes(response)).toBeLessThanOrEqual(
    PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes,
  );
  expect(response.structuredContent).toEqual(JSON.parse(response.content[0].text));
  expect(encoder.encode(canonicalJson(response)).byteLength).toBeLessThanOrEqual(
    AUTHORING_RESULT_LIMITS_V2.completeMcpResultUtf8Bytes,
  );
}

describe("bounded accepted-source patch observation", () => {
  test("exports one handler per observation tool name", async () => {
    expect(PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1).toEqual([
      "source_list",
      "source_read",
      "source_search",
    ]);

    const snapshot = await acceptedSnapshot([{ path: "app/main.ts", source: "export {};\n" }]);
    const { host } = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(host);
    expect(Object.keys(tools).sort()).toEqual([...PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1].sort());
  });

  test("lists canonical TS/TSX/CSS paths and metadata from one host snapshot", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "app/z.tsx", source: "export const zed = 1;\n" },
      { path: "styles/site.css", source: ".card {}\n" },
      { path: "styles/site.module.css", source: ".private {}\n" },
      { path: "app/a.ts", source: "export const alpha = 2;\n" },
    ]);
    const { host, reads } = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(host);
    const { result, response } = await callTool<ListSourceResultV1>(tools, "source_list", {});

    expect(result).toMatchObject({ outcome: "listed", nextCursor: null });
    expectCompleteMcpResultBound(response);
    if (result.outcome !== "listed") return;
    expect(result.files.map((file) => file.path)).toEqual([
      "app/a.ts",
      "app/z.tsx",
      "styles/site.css",
    ]);
    expect(result.files.some((file) => file.path.endsWith(".module.css"))).toBe(false);
    expect(result.files[0]).toMatchObject({ utf8Bytes: 24, logicalLines: 1 });
    expect(reads).toEqual([{ kind: "accepted-source.snapshot" }]);
  });

  test("match keeps the paths holding its text, folded for case and diacritics, under any prefix", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "src/styles/Brand.css", source: "a {}\n" },
      { path: "src/brandé.ts", source: "export {};\n" },
      { path: "src/app.tsx", source: "export {};\n" },
    ]);
    const tools = createPatchSourceObservationToolsV1(hostFor(snapshot).host);
    const paths = async (request: Record<string, unknown>) => {
      const { result } = await callTool<ListSourceResultV1>(tools, "source_list", request);
      return result.outcome === "listed" ? result.files.map((file) => file.path) : result;
    };
    expect(await paths({ match: "BRA" })).toEqual(["src/brandé.ts", "src/styles/Brand.css"]);
    expect(await paths({ match: "brande" })).toEqual(["src/brandé.ts"]);
    expect(await paths({ match: "bra", pathPrefix: "src/styles/" })).toEqual([
      "src/styles/Brand.css",
    ]);
    expect(await paths({ match: "nothing" })).toEqual([]);
    // A continuation repeats the match: the cursor names the filtered enumeration.
    const first = await callTool<ListSourceResultV1>(tools, "source_list", {
      match: "bra",
      limit: 1,
    });
    if (first.result.outcome !== "listed" || first.result.nextCursor === null)
      throw new Error("no continuation");
    expect(await paths({ match: "bra", limit: 1, cursor: first.result.nextCursor })).toEqual([
      "src/styles/Brand.css",
    ]);
    expect(await paths({ limit: 1, cursor: first.result.nextCursor })).toMatchObject({
      outcome: "refused",
    });
  });

  test("match ranks before the limit: a file named by the text first, then names starting with it", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "src/apps/list.ts", source: "export {};\n" },
      { path: "src/application.ts", source: "export {};\n" },
      { path: "src/z/app.ts", source: "export {};\n" },
    ]);
    const tools = createPatchSourceObservationToolsV1(hostFor(snapshot).host);
    const { result } = await callTool<ListSourceResultV1>(tools, "source_list", { match: "app" });
    expect(result.outcome === "listed" && result.files.map((file) => file.path)).toEqual([
      "src/z/app.ts",
      "src/application.ts",
      "src/apps/list.ts",
    ]);
    const first = await callTool<ListSourceResultV1>(tools, "source_list", {
      match: "app",
      limit: 1,
    });
    expect(
      first.result.outcome === "listed" && first.result.files.map((file) => file.path),
    ).toEqual(["src/z/app.ts"]);
  });

  test.each([
    [[], {}],
    [[{ path: "app/main.ts", source: "main\n" }], { pathPrefix: "styles/" }],
  ] as const)(
    "lists an empty selected roster without inventing a cursor",
    async (files, request) => {
      const snapshot = await acceptedSnapshot(files);
      const { result, response } = await callTool<ListSourceResultV1>(
        createPatchSourceObservationToolsV1(hostFor(snapshot).host),
        "source_list",
        request,
      );

      expect(result).toMatchObject({ outcome: "listed", files: [], nextCursor: null });
      expectCompleteMcpResultBound(response);
    },
  );

  test("continues an immutable retained snapshot after the live head moves and stales after retention loss", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "app/a.ts", source: "a\n" },
      { path: "app/b.ts", source: "b\n" },
      { path: "app/c.ts", source: "c\n" },
    ]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const first = await callTool<ListSourceResultV1>(tools, "source_list", { limit: 1 });
    expect(first.result).toMatchObject({ outcome: "listed", files: [{ path: "app/a.ts" }] });
    expectCompleteMcpResultBound(first.response);
    if (first.result.outcome !== "listed" || first.result.nextCursor === null) return;

    const second = await callTool<ListSourceResultV1>(tools, "source_list", {
      limit: 1,
      cursor: first.result.nextCursor,
    });
    expectCompleteMcpResultBound(second.response);
    expect(second.result).toMatchObject({
      outcome: "listed",
      files: [{ path: "app/b.ts" }],
    });

    fixture.current = await acceptedSnapshot(
      [
        { path: "app/a.ts", source: "a\n" },
        { path: "app/b.ts", source: "changed\n" },
        { path: "app/c.ts", source: "c\n" },
      ],
      5,
    );
    if (second.result.outcome !== "listed" || second.result.nextCursor === null) return;
    const retained = await callTool<ListSourceResultV1>(tools, "source_list", {
      limit: 1,
      cursor: second.result.nextCursor,
    });
    expect(retained.result).toMatchObject({
      outcome: "listed",
      acceptedHead: publicHead(snapshot),
      files: [{ path: "app/c.ts" }],
      nextCursor: null,
    });
    fixture.drop(snapshot);
    const stale = await callTool<ListSourceResultV1>(tools, "source_list", {
      limit: 1,
      cursor: first.result.nextCursor,
    });
    expect(stale.result).toMatchObject({
      outcome: "stale",
      acceptedHead: publicHead(fixture.current),
      diagnostics: {
        items: [
          {
            code: "KST_PATCH_BASIS_STALE",
            repair: {
              id: "refresh-patch-basis",
              params: { dimensions: ["seq", "normalizedProjectId"] },
            },
          },
        ],
      },
    });
    expect(fixture.reads).toHaveLength(5);
  });

  test("reports truthful system stale diagnostics when lost retention has no differing fresh head", async () => {
    const original = await acceptedSnapshot([
      { path: "app/a.ts", source: "a\n" },
      { path: "app/b.ts", source: "b\n" },
    ]);
    const first = await callTool<ListSourceResultV1>(
      createPatchSourceObservationToolsV1(hostFor(original).host),
      "source_list",
      { limit: 1 },
    );
    if (first.result.outcome !== "listed" || first.result.nextCursor === null) return;
    for (const current of [null, original] as const) {
      const host: ProtocolHost = {
        async acceptedSource(selector) {
          return selector === undefined ? current : null;
        },
      };
      const { result } = await callTool<ListSourceResultV1>(
        createPatchSourceObservationToolsV1(host),
        "source_list",
        { limit: 1, cursor: first.result.nextCursor },
      );
      expect(result).toMatchObject({
        outcome: "stale",
        diagnostics: {
          items: [
            {
              code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
              repair: { params: { reason: "basis-blob-unavailable" } },
            },
          ],
        },
      });
      if (current === null) expect(result).not.toHaveProperty("acceptedHead");
      else expect(result).toMatchObject({ acceptedHead: publicHead(original) });
    }
  });

  test("reads multiple selections coherently in request order, including line bounds and zero bytes", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "app/main.ts", source: "one\r\ntwo\n" },
      { path: "app/empty.ts", source: "" },
    ]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const { result, response } = await callTool<ReadSourceResultV1>(tools, "source_read", {
      selections: [
        { path: "app/main.ts", startLine: 2, lineCount: 3 },
        { path: "app/empty.ts", startLine: 1, lineCount: 1 },
        { path: "app/main.ts", startLine: 10, lineCount: 1 },
      ],
    });

    expect(result).toMatchObject({ outcome: "read" });
    expectCompleteMcpResultBound(response);
    if (result.outcome !== "read") return;
    expect(result.rows).toEqual([
      expect.objectContaining({
        path: "app/main.ts",
        startLine: 2,
        endLine: 2,
        endOfFile: true,
        text: "two\n",
      }),
      expect.objectContaining({
        path: "app/empty.ts",
        startLine: 1,
        endLine: 0,
        endOfFile: true,
        text: "",
      }),
      expect.objectContaining({
        path: "app/main.ts",
        startLine: 10,
        endLine: 9,
        endOfFile: true,
        text: "",
      }),
    ]);
    expect(fixture.reads).toHaveLength(1);
  });

  test("continues read pages between complete selection rows on the retained snapshot", async () => {
    const original = await acceptedSnapshot([
      { path: "app/a.ts", source: "a".repeat(40_000) },
      { path: "app/b.ts", source: "b".repeat(40_000) },
    ]);
    const fixture = hostFor(original);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const selections = [
      { path: "app/a.ts", lineCount: 1 },
      { path: "app/b.ts", lineCount: 1 },
    ];
    const first = await callTool<ReadSourceResultV1>(tools, "source_read", { selections });
    expect(first.result).toMatchObject({ outcome: "read", rows: [{ path: "app/a.ts" }] });
    if (first.result.outcome !== "read" || first.result.nextCursor === null) return;
    fixture.current = await acceptedSnapshot([{ path: "app/live.ts", source: "live\n" }], 5);
    const second = await callTool<ReadSourceResultV1>(tools, "source_read", {
      selections,
      cursor: first.result.nextCursor,
    });
    expect(second.result).toMatchObject({
      outcome: "read",
      acceptedHead: publicHead(original),
      rows: [{ path: "app/b.ts" }],
      nextCursor: null,
    });
  });

  test("continues search between complete matches and binds the repeated request", async () => {
    const original = await acceptedSnapshot([
      { path: "app/main.ts", source: "needle needle needle\n" },
    ]);
    const fixture = hostFor(original);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const first = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "needle",
      limit: 1,
    });
    expect(first.result).toMatchObject({ outcome: "searched", stoppedBy: "match-limit" });
    if (first.result.outcome !== "searched" || first.result.nextCursor === null) return;
    fixture.current = await acceptedSnapshot([{ path: "app/main.ts", source: "changed\n" }], 5);
    const second = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "needle",
      limit: 1,
      cursor: first.result.nextCursor,
    });
    expect(second.result).toMatchObject({
      outcome: "searched",
      acceptedHead: publicHead(original),
      matches: [{ column: 8 }],
    });
    const mismatched = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "different",
      limit: 1,
      cursor: first.result.nextCursor,
    });
    fixture.drop(original);
    const readsBeforeMismatch = fixture.reads.length;
    const lostAndMismatched = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "different",
      limit: 1,
      cursor: first.result.nextCursor,
    });
    expect(mismatched.result).toMatchObject({
      outcome: "refused",
      diagnostics: { items: [{ code: "KST_PATCH_REQUEST_INVALID" }] },
    });
    expect(lostAndMismatched.result).toMatchObject({
      outcome: "refused",
      diagnostics: { items: [{ code: "KST_PATCH_REQUEST_INVALID" }] },
    });
    expect(fixture.reads).toHaveLength(readsBeforeMismatch);
  });

  test("refuses missing paths and oversized batches without partial rows", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "app/main.ts", source: "small\n" },
      { path: "app/large.ts", source: "x".repeat(70_000) },
    ]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const missing = await callTool<ReadSourceResultV1>(tools, "source_read", {
      selections: [{ path: "app/missing.ts" }],
    });
    expectCompleteMcpResultBound(missing.response);
    expect(missing.result).toMatchObject({
      outcome: "refused",
      acceptedHead: publicHead(snapshot),
      diagnostics: {
        items: [
          { code: "KST_SOURCE_PATH_CONFLICT", repair: { id: "choose-supported-source-path" } },
        ],
      },
    });

    const oversized = await callTool<ReadSourceResultV1>(tools, "source_read", {
      selections: [{ path: "app/large.ts" }],
    });
    expectCompleteMcpResultBound(oversized.response);
    expect(oversized.result).toMatchObject({
      outcome: "refused",
      diagnostics: {
        items: [{ code: "KST_SOURCE_READ_TOO_LARGE", repair: { id: "narrow-source-read" } }],
      },
    });
  });

  test("searches literal matches in path/line/UTF-16-column order", async () => {
    const snapshot = await acceptedSnapshot([
      { path: "app/z.ts", source: "x😀needle\nneedle\n" },
      { path: "app/a.ts", source: "needle\n" },
      { path: "styles/site.css", source: ".needle { color: red; }\n" },
    ]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const { result, response } = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "needle",
      limit: 10,
    });

    expect(result).toMatchObject({ outcome: "searched", stoppedBy: "none" });
    expectCompleteMcpResultBound(response);
    if (result.outcome !== "searched") return;
    expect(result.matches.map((match) => [match.path, match.line, match.column])).toEqual([
      ["app/a.ts", 1, 1],
      ["app/z.ts", 1, 4],
      ["app/z.ts", 2, 1],
      ["styles/site.css", 1, 2],
    ]);
    expect(result.matches[1]!.preview).toMatchObject({ completeLine: true, startColumn: 1 });
  });

  test("bounds long previews at scalar boundaries while retaining the complete match", async () => {
    const source = `${"😀".repeat(1_300)}needle${"😀".repeat(1_300)}\n`;
    const snapshot = await acceptedSnapshot([{ path: "app/long.ts", source }]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const { result, response } = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "needle",
    });

    expect(result).toMatchObject({ outcome: "searched" });
    expectCompleteMcpResultBound(response);
    if (result.outcome !== "searched") return;
    const preview = result.matches[0]!.preview;
    expect(preview.completeLine).toBe(false);
    expect(preview.text).toContain("needle");
    expect(encoder.encode(preview.text).byteLength).toBeLessThanOrEqual(
      PATCH_LIMITS_V1.searchPreviewUtf8Bytes,
    );
    expect(preview.text.charCodeAt(0)).not.toBeGreaterThanOrEqual(0xdc00);
    const lastCode = preview.text.charCodeAt(preview.text.length - 1);
    expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
  });

  test("stops search before the structural result exceeds 64 KiB", async () => {
    const source = `${"needle ".repeat(20_000)}\n`;
    const snapshot = await acceptedSnapshot([{ path: "app/many.ts", source }]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const { result, response } = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "needle",
      limit: 100,
    });

    expect(result).toMatchObject({ outcome: "searched", stoppedBy: "result-byte-limit" });
    if (result.outcome !== "searched") return;
    expect(result.matches.length).toBeGreaterThan(0);
    expectCompleteMcpResultBound(response);
  });

  test("rejects malformed surrogate input before touching the host", async () => {
    const snapshot = await acceptedSnapshot([{ path: "app/main.ts", source: "needle\n" }]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const { result, response } = await callTool<SearchSourceResultV1>(tools, "source_search", {
      query: "\ud800",
    });

    expect(result).toMatchObject({
      outcome: "refused",
      diagnostics: {
        items: [
          {
            code: "KST_PATCH_REQUEST_INVALID",
            repair: { id: "fix-patch-request", params: { reason: "unpaired-surrogate" } },
          },
        ],
      },
    });
    expectCompleteMcpResultBound(response);
    expect(fixture.reads).toEqual([]);
  });

  test("bounds hostile keys and path prefixes before echoing a request diagnostic", async () => {
    const snapshot = await acceptedSnapshot([{ path: "app/main.ts", source: "needle\n" }]);
    const fixture = hostFor(snapshot);
    const tools = createPatchSourceObservationToolsV1(fixture.host);
    const hostileKey = "unknown-".concat("k".repeat(70_000));
    const extraKey = await callTool<ListSourceResultV1>(tools, "source_list", {
      [hostileKey]: true,
    });

    expect(extraKey.result).toMatchObject({
      outcome: "refused",
      diagnostics: { items: [{ code: "KST_PATCH_REQUEST_INVALID" }] },
    });
    expect(JSON.stringify(extraKey.result)).not.toContain(hostileKey);
    expectCompleteMcpResultBound(extraKey.response);

    const hostilePrefix = "a".repeat(70_000);
    const pathPrefix = await callTool<ListSourceResultV1>(tools, "source_list", {
      pathPrefix: hostilePrefix,
    });
    expect(pathPrefix.result).toMatchObject({
      outcome: "refused",
      diagnostics: {
        items: [
          { code: "KST_PATCH_REQUEST_TOO_LARGE", repair: { params: { axis: "path-utf8-bytes" } } },
        ],
      },
    });
    expect(JSON.stringify(pathPrefix.result)).not.toContain(hostilePrefix);
    expectCompleteMcpResultBound(pathPrefix.response);
    expect(fixture.reads).toEqual([]);
  });

  test("fully validates a closed cursor before an unavailable host is consulted", async () => {
    const reads: { readonly kind: "accepted-source.snapshot" }[] = [];
    const host: ProtocolHost = {
      async acceptedSource() {
        reads.push({ kind: "accepted-source.snapshot" });
        throw new Error("host unavailable");
      },
    };
    const cursor = Buffer.from(
      JSON.stringify({
        revision: 2,
        tool: "source_list",
        snapshot: "invalid",
        requestHash: "0".repeat(64),
        position: "app/main.ts",
        unexpected: true,
      }),
      "utf8",
    ).toString("base64url");
    const { result, response } = await callTool<ListSourceResultV1>(
      createPatchSourceObservationToolsV1(host),
      "source_list",
      { cursor },
    );

    expect(result).toMatchObject({
      outcome: "refused",
      diagnostics: {
        items: [
          { code: "KST_PATCH_REQUEST_INVALID", repair: { params: { reason: "cursor-shape" } } },
        ],
      },
    });
    expect(reads).toEqual([]);
    expectCompleteMcpResultBound(response);
  });

  test("accepts and preserves each head string at 256 UTF-8 bytes", async () => {
    const fields = ["sessionId", "walEpoch"] as const;
    const headAtLimit = `${"h".repeat(254)}é`;
    const headOverLimit = `${headAtLimit}h`;
    for (const field of fields) {
      const validSnapshot = await acceptedSnapshot(
        [{ path: "app/main.ts", source: "needle\n" }],
        4,
        { [field]: headAtLimit },
      );
      const validFixture = hostFor(validSnapshot);
      const valid = await callTool<ListSourceResultV1>(
        createPatchSourceObservationToolsV1(validFixture.host),
        "source_list",
        {},
      );
      expect(valid.result).toMatchObject({
        outcome: "listed",
        acceptedHead: publicHead(validSnapshot),
      });
      expectCompleteMcpResultBound(valid.response);

      const invalidSnapshot = await acceptedSnapshot(
        [{ path: "app/main.ts", source: "needle\n" }],
        4,
        { [field]: headOverLimit },
      );
      const invalidFixture = hostFor(invalidSnapshot);
      const invalid = await callTool<ListSourceResultV1>(
        createPatchSourceObservationToolsV1(invalidFixture.host),
        "source_list",
        {},
      );
      expect(invalid.result).toMatchObject({
        outcome: "refused",
        diagnostics: { items: [{ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" }] },
      });
      expectCompleteMcpResultBound(invalid.response);
      expect(invalidFixture.reads).toEqual([{ kind: "accepted-source.snapshot" }]);
    }
  });

  test("keeps an immutable snapshot cursor within its 2048-byte wire bound", async () => {
    const snapshot = await acceptedSnapshot(
      [
        { path: "app/a.ts", source: "a\n" },
        { path: "app/b.ts", source: "b\n" },
      ],
      4,
      {
        sessionId: `${"s".repeat(254)}é`,
        walEpoch: `${"w".repeat(254)}é`,
      },
    );
    const { result } = await callTool<ListSourceResultV1>(
      createPatchSourceObservationToolsV1(hostFor(snapshot).host),
      "source_list",
      { pathPrefix: "", limit: 1 },
    );
    expect(result.outcome).toBe("listed");
    if (result.outcome !== "listed" || result.nextCursor === null) return;
    expect(encoder.encode(result.nextCursor).byteLength).toBeLessThanOrEqual(
      PATCH_LIMITS_V1.cursorUtf8Bytes,
    );
  });

  test("continues list pages when a valid path would overflow the cursor if JSON-escaped", async () => {
    const escapedPath = `app/z${"\u0001".repeat(500)}.css`;
    expect(encoder.encode(escapedPath).byteLength).toBeLessThanOrEqual(
      PATCH_LIMITS_V1.pathUtf8Bytes,
    );
    const snapshot = await acceptedSnapshot([
      { path: "app/a.ts", source: "a\n" },
      { path: escapedPath, source: "z\n" },
    ]);
    const tools = createPatchSourceObservationToolsV1(hostFor(snapshot).host);
    const first = await callTool<ListSourceResultV1>(tools, "source_list", { limit: 1 });
    expect(first.result).toMatchObject({
      outcome: "listed",
      files: [{ path: "app/a.ts" }],
    });
    if (first.result.outcome !== "listed" || first.result.nextCursor === null) return;
    expect(encoder.encode(first.result.nextCursor).byteLength).toBeLessThanOrEqual(
      PATCH_LIMITS_V1.cursorUtf8Bytes,
    );
    const second = await callTool<ListSourceResultV1>(tools, "source_list", {
      limit: 1,
      cursor: first.result.nextCursor,
    });
    expect(second.result).toMatchObject({
      outcome: "listed",
      files: [{ path: escapedPath }],
      nextCursor: null,
    });
  });

  test("refuses the oversized host-head reproduction before projection capture", async () => {
    const snapshot = await acceptedSnapshot([{ path: "app/main.ts", source: "needle\n" }], 4, {
      sessionId: "h".repeat(70_000),
    });
    const fixture = hostFor(snapshot);
    const { result, response } = await callTool<ListSourceResultV1>(
      createPatchSourceObservationToolsV1(fixture.host),
      "source_list",
      {},
    );

    expect(result).toMatchObject({
      outcome: "refused",
      diagnostics: {
        items: [
          {
            code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
            repair: { params: { reason: "record-invalid" } },
          },
        ],
      },
    });
    expectCompleteMcpResultBound(response);
    expect(fixture.reads).toEqual([{ kind: "accepted-source.snapshot" }]);
  });

  test("retains a valid accepted head on a bounded pure-result overflow", async () => {
    const snapshot = await acceptedSnapshot([{ path: "app/main.ts", source: "needle\n" }]);
    const result = readSourceFromAcceptedSnapshotV1(snapshot, {
      selections: [{ path: "x".repeat(70_000) }],
    });

    expect(result).toMatchObject({
      outcome: "refused",
      acceptedHead: publicHead(snapshot),
      diagnostics: {
        items: [
          {
            code: "KST_PATCH_REQUEST_TOO_LARGE",
            repair: { params: { axis: "source-result-utf8-bytes" } },
          },
        ],
      },
    });
  });

  test("accepts the exact complete result boundary and refuses the next byte", async () => {
    async function readWithSourceLength(sourceLength: number) {
      const snapshot = await acceptedSnapshot([
        {
          path: "app/boundary.ts",
          source: "x".repeat(sourceLength),
        },
      ]);
      const fixture = hostFor(snapshot);
      return callTool<ReadSourceResultV1>(
        createPatchSourceObservationToolsV1(fixture.host),
        "source_read",
        { selections: [{ path: "app/boundary.ts" }] },
      );
    }

    const oneByte = await readWithSourceLength(1);
    expectCompleteMcpResultBound(oneByte.response);
    const exactLength =
      PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes -
      completeMcpResultBytes(oneByte.response) +
      1;
    const exact = await readWithSourceLength(exactLength);
    expect(exact.result).toMatchObject({ outcome: "read" });
    expect(completeMcpResultBytes(exact.response)).toBe(
      PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes,
    );

    const over = await readWithSourceLength(exactLength + 1);
    expect(over.result).toMatchObject({
      outcome: "refused",
      diagnostics: { items: [{ code: "KST_SOURCE_READ_TOO_LARGE" }] },
    });
    expectCompleteMcpResultBound(over.response);
  });
});

/**
 * The standard target surface's `source_read`: the row states its file's total and whether the
 * range stops before the end, and the model reads each row as numbered plain text beside a JSON
 * text without the observation envelope.
 */
describe("source_read rows on the standard target surface", () => {
  const target = { kind: "project" } as const;
  const basis = {
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: { sessionId: "s", walEpoch: "e", seq: 1, projectId: `npr2_b3:${"c".repeat(32)}` },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  } as const;
  const context = {
    revision: 1 as const,
    transport: "mcp" as const,
    invocationId: `ati1_b3:${"e".repeat(32)}` as const,
    attachment: { revision: 1 as const, client: "pi" as const, key: "conversation" },
  };
  const numbered = (count: number, name: string) =>
    Array.from({ length: count }, (_, index) => `const ${name}${index + 1} = ${index + 1};\n`).join(
      "",
    );
  /** The seven modules of the todo run's recipe; two are longer than the default read. */
  const files = [
    { path: "src/app.tsx", source: numbered(18, "app") },
    { path: "src/areas/tasks.area.ts", source: numbered(6, "area") },
    { path: "src/tasks/all.tsx", source: numbered(452, "all") },
    { path: "src/tasks/collection.ts", source: numbered(20, "collection") },
    { path: "src/tasks/new.tsx", source: numbered(120, "create") },
    { path: "src/tasks/record.tsx", source: numbered(256, "record") },
    { path: "src/tasks/edit.tsx", source: numbered(140, "edit") },
  ];
  async function read(
    selections: readonly Record<string, unknown>[],
    allowsWrite?: (path: string) => boolean,
  ) {
    const surface = createSourceTargetToolSurfaceV1({
      host: {
        observe: async () => ({
          target,
          basis,
          draftBasis: basis,
          draft: { generation: 1, dirty: false, invalidated: false },
          files,
          acceptedFiles: files,
          ...(allowsWrite === undefined ? {} : { allowsWrite }),
        }),
        mutate: async () => {
          throw new Error("a read does not mutate");
        },
        recover: async () => null,
      },
    });
    return (await surface.call("source_read", { selections }, context)) as {
      readonly content: readonly { readonly text: string }[];
      readonly structuredContent: { readonly rows: readonly Record<string, unknown>[] };
    };
  }

  test("a read at the default count states each file's total and that the longer two continue", async () => {
    const result = await read(files.map((file) => ({ path: file.path })));
    const rows = result.structuredContent.rows;
    expect(rows.map((row) => [row.path, row.lineCount, row.totalLines, row.continues])).toEqual([
      ["src/app.tsx", 18, 18, false],
      ["src/areas/tasks.area.ts", 6, 6, false],
      ["src/tasks/all.tsx", 200, 452, true],
      ["src/tasks/collection.ts", 20, 20, false],
      ["src/tasks/new.tsx", 120, 120, false],
      ["src/tasks/record.tsx", 200, 256, true],
      ["src/tasks/edit.tsx", 140, 140, false],
    ]);
    const headers = result.content.slice(1).map((block) => block.text.split("\n")[0]);
    expect(headers).toEqual([
      "src/app.tsx  18 lines, showing 1-18",
      "src/areas/tasks.area.ts  6 lines, showing 1-6",
      "src/tasks/all.tsx  452 lines, showing 1-200, continues",
      "src/tasks/collection.ts  20 lines, showing 1-20",
      "src/tasks/new.tsx  120 lines, showing 1-120",
      "src/tasks/record.tsx  256 lines, showing 1-200, continues",
      "src/tasks/edit.tsx  140 lines, showing 1-140",
    ]);
    // A range that reaches the end says nothing more; one that starts later numbers from there.
    const tail = await read([{ path: "src/tasks/all.tsx", startLine: 201, lineCount: 252 }]);
    expect(tail.structuredContent.rows[0]).toMatchObject({ totalLines: 452, continues: false });
    expect(tail.content[1]!.text.split("\n").slice(0, 2)).toEqual([
      "src/tasks/all.tsx  452 lines, showing 201-452",
      "201\tconst all201 = 201;",
    ]);
  });

  test("each row is numbered plain text, and the JSON text holds no envelope", async () => {
    const result = await read([{ path: "src/app.tsx", lineCount: 3 }]);
    expect(result.content).toHaveLength(2);
    expect(result.content[1]!.text).toBe(
      [
        "src/app.tsx  18 lines, showing 1-3, continues",
        "1\tconst app1 = 1;",
        "2\tconst app2 = 2;",
        "3\tconst app3 = 3;",
      ].join("\n"),
    );
    const json = JSON.parse(result.content[0]!.text);
    expect(json).toEqual({
      diagnostics: [],
      nextCursor: null,
      outcome: "read",
      revision: 1,
      target,
    });
    expect(result.structuredContent).toMatchObject({ basis, draftBasis: basis });
  });

  test("a path no file has reads as missing from the current revision, apart from a path outside the target", async () => {
    // templates-first.tool-library frame 1350: a save had removed the page file at /.
    const missing = (await read([{ path: "src/routes/index.tsx" }])) as unknown as {
      readonly structuredContent: { readonly outcome: string; readonly diagnostics: unknown };
    };
    expect(missing.structuredContent).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_PATH_CONFLICT",
          message:
            'No file "src/routes/index.tsx" exists in this target\'s current revision: it was never written, ' +
            "or a save removed it (a template or assembly change can remove a page file). Call source_list to see " +
            "the files that exist; to add this file, call source_edit write with its complete source.",
          repair: {
            id: "choose-supported-source-path",
            params: { path: "src/routes/index.tsx", reason: "missing-source" },
          },
        },
      ],
    });
    const outside = (await read([{ path: "lib/outside.ts" }], (path) =>
      path.startsWith("src/"),
    )) as unknown as {
      readonly structuredContent: { readonly diagnostics: unknown };
    };
    expect(outside.structuredContent.diagnostics).toMatchObject([
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        message: "Source path does not belong to this target: lib/outside.ts",
      },
    ]);
  });

  test("the text bound measures the numbered text the model reads", async () => {
    // Each one-character line is 4 bytes of the JSON text but 11 of the numbered block.
    files.push({ path: "src/x.ts", source: "x\n".repeat(8000) });
    try {
      const selections = Array.from({ length: 8 }, (_, index) => ({
        path: "src/x.ts",
        startLine: index * 1000 + 1,
        lineCount: 1000,
      }));
      const result = await read(selections);
      const structured = result.structuredContent as unknown as {
        readonly rows: readonly unknown[];
        readonly nextCursor: string | null;
      };
      // The JSON alone fits all eight; the numbered text does not, so the page stops early.
      expect(structured.rows.length).toBeLessThan(8);
      expect(structured.rows.length).toBeGreaterThan(0);
      expect(structured.nextCursor).not.toBeNull();
      expect(Buffer.byteLength(canonicalJson({ content: result.content }))).toBeLessThanOrEqual(
        AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
      );
    } finally {
      files.pop();
    }
  });

  test("a numbered read and a write's changed lines use one numbering", async () => {
    const before = files[0]!.source;
    const after = before
      .replace("const app2 = 2;\n", "const app2 = 2;\nconst inserted = 0;\n")
      .replace("const app15 = 15;\n", "const app15 = 15;\nconst second = 0;\nconst third = 0;\n");
    const { diff, changedLines } = renderNfModuleHunksV1(
      before,
      nfLineDiffHunksV1(before, after),
      [],
    );
    const lineCount = after.split("\n").length - 1;
    const [, block] = modelToolContentV1({
      modules: [{ path: "src/app.tsx", change: "spliced", lineCount, changedLines, diff }],
    });
    expect(block!.text.split("\n")[0]).toBe("src/app.tsx  21 lines, changed 3, 17-18");
    const added = diff.split("\n").filter((line) => line.startsWith("+"));
    files[0] = { path: "src/app.tsx", source: after };
    try {
      const shown = (await read([{ path: "src/app.tsx" }])).content[1]!.text.split("\n").slice(1);
      // Each changed line the header names is the read's line of that number.
      const named = changedLines.flatMap(([first, last]) =>
        Array.from({ length: last - first + 1 }, (_, index) => shown[first + index - 1]!),
      );
      expect(named.map((line) => line.split("\t")[1])).toEqual(added.map((line) => line.slice(1)));
      expect(named.map((line) => Number(line.split("\t")[0]))).toEqual([3, 17, 18]);
    } finally {
      files[0] = { path: "src/app.tsx", source: before };
    }
  });
});
