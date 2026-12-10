// @vitest-environment jsdom
// The tool card of a source observation: results come from the real source-target tool surface and
// the recorded Pi transcript, so a change to the served shape breaks these cases.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createSourceTargetToolSurfaceV1,
  type SourceTargetToolHostV1,
} from "@karst/authoring-surface/source-target-tools";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { ToolRow } from "../src/activity-list";
import { toolRowView } from "../src/activity-model";
import { initialHelmState, reduceHelm, type HelmToolCall, type HelmToolPart } from "../src/state";
import { ToolBody } from "../src/tool-card";
import { readPiTranscriptFile } from "./helpers/pi-transcript";

afterEach(() => {
  document.body.replaceChildren();
});

const context = {
  revision: 1,
  transport: "mcp",
  invocationId: `ati1_b3:${"c".repeat(32)}`,
  attachment: { revision: 1, client: "pi", key: "conversation" },
} as const;
const hex = "0".repeat(32);
const basis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
    derivationContextId: `dc1_b3:${hex}`,
  },
} as const;
const APP = "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n";
const STYLE = "main { color: red; }\n";

type Draft = { readonly generation: number; dirty: boolean; invalidated: boolean };

/** One call of the real tool surface, framed as the Karst Pi extension hands it to Helm. */
async function served(
  toolName: string,
  args: Record<string, unknown>,
  draft: Draft = { generation: 1, dirty: false, invalidated: false },
): Promise<HelmToolCall> {
  const host: SourceTargetToolHostV1 = {
    observe: async (target) => ({
      target,
      basis,
      draftBasis: basis,
      draft,
      files: [
        { path: "src/app.tsx", source: APP },
        { path: "src/app.css", source: STYLE },
      ],
      acceptedFiles: [],
    }),
    mutate: async () => {
      throw new Error("an observation does not mutate");
    },
    recover: async () => null,
  };
  const result = await createSourceTargetToolSurfaceV1({ host }).call(toolName, args, context);
  return {
    toolCallId: "call-1",
    toolName,
    status: "completed",
    argsText: JSON.stringify(args),
    args,
    result: {
      content: (result as { readonly content: unknown }).content,
      details: { mcpTool: toolName, result },
    },
  } as never;
}

/** As a browser pass read it from real Pi 1.5.0: `isError`, the domain JSON as text, empty details. */
async function refusedRequest(): Promise<HelmToolCall> {
  const framed = await served("source_read", { selections: [] });
  const { content } = framed.result as { readonly content: readonly { readonly text: string }[] };
  return {
    ...framed,
    status: "error",
    result: {
      content: [{ type: "text", text: content[0]!.text }],
      details: {},
    },
  } as never;
}

function mount(part: HelmToolCall): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  render((() => <ToolBody part={part} consent />) as never, host);
  flush();
  return host;
}

/** The call as a finished turn's open row, expanded. */
function mountRow(part: HelmToolCall): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const row = {
    toolCallId: part.toolCallId,
    part: part as HelmToolPart,
    view: toolRowView(part, { live: false }),
    open: true,
    stream: null,
    question: false,
    input: false,
    nested: [],
  };
  render((() => <ToolRow row={row} consent />) as never, host);
  flush();
  return host;
}

const observationOf = (host: HTMLElement, outcome: string): string =>
  host.querySelector(`[data-helm-observation='${outcome}']`)?.textContent ?? "";

describe("a source observation's tool card", () => {
  test("source_read shows each row's path, line range, total and text", async () => {
    const part = await served("source_read", {
      selections: [{ path: "src/app.tsx", startLine: 2, lineCount: 1 }, { path: "src/app.css" }],
    });
    const host = mount(part);
    // Several files are closed rows, as a change's files are.
    const items = [...host.querySelectorAll("[data-helm-file-list] > li")];
    expect(
      items.map((item) => [
        item.getAttribute("data-helm-file"),
        item.querySelector("[data-helm-file-summary]")?.textContent,
      ]),
    ).toEqual([
      ["src/app.tsx", "line 2 of 3"],
      ["src/app.css", "1 line"],
    ]);
    expect(host.querySelector("[data-helm-observed-range]")).toBeNull();
    for (const item of items) item.querySelector("button")!.click();
    flush();
    const [app, css] = items.map((item) => item.textContent);
    expect(app).toContain("export const two = 2;");
    expect(app).toContain("More lines follow from line 3.");
    expect(css).toContain("main { color: red; }");
    expect(css).not.toContain("More lines follow");
  });

  test("source_read groups a file's ranges, and one file shows them without a list", async () => {
    const parts = [
      { path: "src/app.tsx", startLine: 1, lineCount: 1 },
      { path: "src/app.tsx", startLine: 3, lineCount: 1 },
    ];
    const one = mount(await served("source_read", { selections: parts }));
    expect(one.querySelector("[data-helm-file-list]")).toBeNull();
    expect(one.querySelectorAll("[data-helm-observed-range]")).toHaveLength(2);
    const two = mount(
      await served("source_read", { selections: [...parts, { path: "src/app.css" }] }),
    );
    const summaries = [...two.querySelectorAll("[data-helm-file-summary]")];
    expect(summaries.map((summary) => summary.textContent)).toEqual(["2 parts", "1 line"]);
  });

  test("source_read shows a selection it could not read beside the ones it could", async () => {
    const part = await served("source_read", {
      selections: [{ path: "src/app.css" }, { path: "src/gone.tsx" }],
    });
    const host = mount(part);
    const shown = host.querySelector("[data-helm-observation='read']");
    expect(shown?.textContent).toContain("main { color: red; }");
    const diagnostic = shown?.querySelector("[data-helm-diagnostic]");
    expect(diagnostic?.textContent).toContain("src/gone.tsx");
    expect(diagnostic?.getAttribute("data-helm-diagnostic")).toMatch(/^KST_[A-Z0-9_]+$/u);
  });

  test("a long diagnostic on a read that worked is a closed row; on a refusal it is open", async () => {
    const part = await served("source_read", { selections: [{ path: "src/app.css" }] });
    const row = (part.result as { details: { result: { structuredContent: object } } }).details
      .result.structuredContent;
    const message = `This read left one file out. ${"Advice. ".repeat(60)}The end.`;
    const diagnosed = (change: object, code = "KST_TEST_A") =>
      mount({
        ...part,
        result: {
          details: {
            mcpTool: "source_read",
            result: {
              structuredContent: {
                ...row,
                ...change,
                diagnostics: [{ code, fault: "user", message }],
              },
            },
          },
        },
      } as HelmToolCall).querySelector("[data-helm-diagnostic]")!;
    const read = diagnosed({});
    expect(read.textContent).toContain("This read left one file out.");
    expect(read.textContent).not.toContain("The end.");
    read.querySelector("button")!.click();
    flush();
    expect(read.textContent).toContain("The end.");
    const refused = diagnosed({ outcome: "refused", rows: [] });
    expect(refused.querySelector("button")).toBeNull();
    expect(refused.textContent).toContain("The end.");
    // Only a registered notice is out of the error colour.
    expect(read.hasAttribute("data-helm-notice")).toBe(false);
    const notice = diagnosed({}, "KST_CLIENT_STATE_RESET");
    expect(notice.hasAttribute("data-helm-notice")).toBe(true);
    expect(notice.outerHTML).not.toContain("destructive");
  });

  test("source_read of nothing readable reads as a refusal, with its diagnostics", async () => {
    const part = await served("source_read", { selections: [{ path: "src/gone.tsx" }] });
    const shown = mount(part).querySelector("[data-helm-observation='refused']");
    expect(shown?.textContent).toContain("Refused: no source returned");
    expect(shown?.querySelector("[data-helm-diagnostic]")?.textContent).toContain("src/gone.tsx");
  });

  test("a request the tool refuses before reading reads as a refusal", async () => {
    const shown = mount(await refusedRequest()).querySelector("[data-helm-observation='refused']");
    expect(shown?.querySelector("[data-helm-diagnostic]")?.textContent).toMatch(/KST_[A-Z0-9_]+/u);
  });

  test("a refused observation's row reads as a failed read, not a completed one", async () => {
    const before = await served("source_read", { selections: [{ path: "src/gone.tsx" }] });
    for (const part of [before, await refusedRequest()]) {
      const row = mountRow(part).querySelector("[data-helm-tool]");
      expect(row?.getAttribute("data-tool-state")).toBe("failed");
      expect(row?.querySelector("[data-helm-tool-label]")?.textContent).toBe(
        "Could not read source",
      );
    }
  });

  test("an error that is not a refused request folds as a generic failure", () => {
    const failed = {
      toolCallId: "call-1",
      toolName: "source_read",
      status: "error",
      argsText: "{}",
      args: {},
      result: {
        content: [{ type: "text", text: "source_read call failed" }],
        details: {},
      },
    } as never;
    const host = mountRow(failed);
    expect(host.querySelector("[data-helm-observation]")).toBeNull();
    const row = host.querySelector("[data-helm-tool]");
    expect(row?.getAttribute("data-tool-state")).toBe("failed");
    expect(row?.querySelector("[data-helm-tool-label]")?.textContent).toBe("source_read error");
  });

  test("source_list shows each file's line count and says when more follow", async () => {
    const part = await served("source_list", { limit: 1 });
    const shown = observationOf(mount(part), "listed");
    expect(shown).toContain("src/app.tsx3 lines · 68 B");
    expect(shown).not.toContain("src/app.css");
    expect(shown).toContain("More results were not returned.");
  });

  test("source_search shows each match and its preview, and says when there are none", async () => {
    const found = observationOf(mount(await served("source_search", { query: "two" })), "searched");
    expect(found).toContain("src/app.tsx:2:14export const two = 2;");
    expect(found).not.toContain("More results");
    const none = observationOf(
      mount(await served("source_search", { query: "absent" })),
      "searched",
    );
    expect(none).toContain("No matches.");
  });

  test("a note names the source only when it is not a clean draft of the project", async () => {
    const args = { selections: [{ path: "src/app.css" }] };
    const clean = observationOf(mount(await served("source_read", args)), "read");
    expect(clean).not.toContain("Draft");
    expect(clean).not.toContain("Saved source");
    const pending = observationOf(
      mount(await served("source_read", args, { generation: 2, dirty: true, invalidated: true })),
      "read",
    );
    expect(pending).toContain("Draft with unsaved changes");
    expect(pending).toContain("Saved source changed; merge or discard pending work.");
    const accepted = observationOf(
      mount(
        await served(
          "source_read",
          { ...args, view: "accepted" },
          { generation: 2, dirty: true, invalidated: true },
        ),
      ),
      "read",
    );
    expect(accepted).toContain("Saved source");
    expect(accepted).not.toContain("Saved source changed");
  });

  test("a program target's note names the program", async () => {
    const part = await served("source_read", { selections: [{ path: "src/app.css" }] });
    const row = structuredClone(
      (part.result as { details: { result: { structuredContent: Record<string, unknown> } } })
        .details.result.structuredContent,
    );
    const head = `mpr1_b3:${hex}`;
    const program = {
      ...row,
      target: { kind: "program", programId: "orders" },
      basis: { kind: "program", intent: "update", head },
    };
    const updated = {
      ...part,
      result: { details: { mcpTool: "source_read", result: { structuredContent: program } } },
    } as HelmToolCall;
    expect(observationOf(mount(updated), "read")).toContain("Program orders");
  });

  test("a result it cannot decode stays visible as generic details", async () => {
    const part = await served("source_read", { selections: [{ path: "src/app.css" }] });
    const row = (part.result as { details: { result: { structuredContent: object } } }).details
      .result.structuredContent;
    const unreadable = {
      ...part,
      result: {
        details: {
          mcpTool: "source_read",
          result: { structuredContent: { ...row, rows: [{ path: "src/app.css" }] } },
        },
      },
    } as HelmToolCall;
    const host = mountRow(unreadable);
    expect(host.querySelector("[data-helm-observation]")).toBeNull();
    // The panel previews the first lines; the rest shows once the block grows.
    const result = host.querySelector("[data-helm-detail='Result']")!;
    result.querySelector<HTMLButtonElement>("button[data-code-preview]")?.click();
    flush();
    expect(result.textContent).toContain("src/app.css");
  });

  test("the recorded Pi source_read renders as a read", () => {
    const fixture = join(
      dirname(fileURLToPath(import.meta.url)),
      "fixtures",
      "pi-rpc-read-source.jsonl",
    );
    const state = readPiTranscriptFile(fixture).reduce(reduceHelm, initialHelmState);
    const tool = state.messages
      .flatMap((message) => ("parts" in message ? message.parts : []))
      .find((part) => part.kind === "tool" && part.toolName === "source_read");
    expect(observationOf(mount(tool as HelmToolCall), "read")).toContain("src/");
  });
});
