// @vitest-environment jsdom
// A dry run's tool card: the call completes and saves nothing, and the card says which.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { programSaveOf } from "../src/program-links";
import type { HelmToolCall } from "../src/state";
import { ToolBody } from "../src/tool-card";

afterEach(() => {
  document.body.replaceChildren();
});

const envelope = {
  revision: 1,
  target: { kind: "project" },
  basis: { kind: "project" },
  draft: { generation: 0, dirty: false, invalidated: false },
  diagnostics: [],
};
const previewed = {
  ...envelope,
  outcome: "previewed",
  changed: { created: ["src/new.ts"], updated: ["src/app.tsx"], deleted: [] },
  sourceChanges: [],
  sourcePreview: { items: [], omittedPaths: [] },
  assessment: { revision: 2, outcome: "allow" },
  confirmation: { required: true, reasons: ["authority-expansion"] },
};
const script = { stdout: "done\n", stderr: "", exitCode: 0, truncated: false };
const refusal = {
  revision: 1,
  outcome: "refused",
  diagnostics: [
    {
      code: "KST_HISTORY_STATE_CONFLICT",
      fault: "user",
      message: "Return to latest before editing source or drafts.",
      repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
    },
  ],
};
const PATCH = "*** Begin Patch\n*** Delete File: src/old.ts\n*** End Patch\n";

function call(
  toolName: string,
  args: Record<string, unknown>,
  value: Record<string, unknown>,
): HelmToolCall {
  const text = JSON.stringify(value);
  return {
    toolCallId: "dry-1",
    toolName,
    status: "completed",
    argsText: JSON.stringify(args),
    args,
    result: {
      content: [{ type: "text", text }],
      details: { mcpTool: toolName, result: { content: [{ type: "text", text }] } },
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

describe("a dry run's tool card", () => {
  test.each([
    ["apply_patch", { dryRun: true, patch: PATCH }],
    ["source_edit", { dryRun: true, files: [] }],
  ])("%s says nothing changed and what a save would do", (tool, args) => {
    const part = call(tool, args, previewed);
    const shown = mount(part).querySelector("[data-helm-dry-run='previewed']");
    expect(shown?.textContent).toContain("Dry run: nothing changed");
    expect(shown?.textContent).toContain("Would changesrc/new.tssrc/app.tsx");
    expect(shown?.textContent).toContain("Assessment: allow");
    expect(shown?.textContent).toContain("A save would need confirmation: authority-expansion");
    expect(programSaveOf(part)).toBeNull();
  });

  test("an apply_patch that would change nothing, and a refused one, say so", () => {
    const unchanged = mount(
      call("apply_patch", { dryRun: true, patch: PATCH }, { ...envelope, outcome: "unchanged" }),
    ).querySelector("[data-helm-dry-run='unchanged']");
    expect(unchanged?.textContent).toContain("This call would change no source.");
    const refused = mount(call("apply_patch", { dryRun: true, patch: PATCH }, refusal));
    const shown = refused.querySelector("[data-helm-dry-run='refused']");
    expect(shown?.textContent).toContain("Dry run: nothing changed");
    expect(shown?.textContent).toContain("KST_HISTORY_STATE_CONFLICT");
  });

  describe("application_write", () => {
    const operations = [{ kind: "member.tag" }, { kind: "member.tag" }];
    const entries = [
      { index: 0, outcome: "changed" },
      { index: 1, outcome: "unchanged" },
    ];

    test("says nothing changed, with its operations, modules and confirmation, never a save", () => {
      const part = call(
        "application_write",
        { dryRun: true, operations },
        {
          ...envelope,
          target: { kind: "program", programId: "demo" },
          outcome: "previewed",
          entries,
          modules: [
            { path: "src/a.tsx", change: "spliced", lineCount: 1, changedLines: [], diff: "" },
          ],
          confirmation: { required: true, reasons: ["removes-authored-objects"] },
        },
      );
      const host = mount(part);
      const shown = host.querySelector("[data-helm-dry-run='previewed']");
      expect(shown?.textContent).toContain("Dry run: nothing changed");
      expect(shown?.textContent).toContain("Would change 1 of 2 operations");
      expect(shown?.textContent).toContain("Would changesrc/a.tsx");
      expect(shown?.textContent).toContain(
        "A save would need confirmation: removes-authored-objects",
      );
      expect(programSaveOf(part)).toBeNull();
      expect(host.querySelector("[data-helm-program-save]")).toBeNull();
    });

    test("a refusal reads as one, with its diagnostics", () => {
      const shown = mount(
        call("application_write", { dryRun: true, operations }, refusal),
      ).querySelector("[data-helm-dry-run='refused']");
      expect(shown?.textContent).toContain("Dry run: nothing changed");
      expect(shown?.textContent).toContain("The proposal was refused.");
      expect(shown?.textContent).toContain("KST_HISTORY_STATE_CONFLICT");
    });

    test("a refused batch counts no operations, whatever its entries report", () => {
      const shown = mount(
        call(
          "application_write",
          { dryRun: true, operations },
          { ...refusal, entries: [{ index: 1, outcome: "refused" }] },
        ),
      ).querySelector("[data-helm-dry-run='refused']");
      expect(shown?.textContent).toContain("The proposal was refused.");
      expect(shown?.textContent).not.toContain("operations");
    });

    test("a batch that changes nothing counts its operations", () => {
      const shown = mount(
        call(
          "application_write",
          { dryRun: true, operations },
          { ...envelope, outcome: "unchanged", entries: [entries[1]] },
        ),
      ).querySelector("[data-helm-dry-run='unchanged']");
      expect(shown?.textContent).toContain("Would change 0 of 1 operations");
    });

    test("a write is not one", () => {
      const host = mount(
        call("application_write", { operations }, { ...envelope, status: "saved", entries }),
      );
      expect(host.querySelector("[data-helm-dry-run]")).toBeNull();
    });
  });

  test.each([
    ["apply_patch", { patch: PATCH }],
    ["apply_patch", { dryRun: false, patch: PATCH }],
    ["source_edit", { files: [] }],
  ])("%s without dryRun true is not one, whatever its result", (tool, args) => {
    expect(mount(call(tool, args, previewed)).querySelector("[data-helm-dry-run]")).toBeNull();
  });

  test("a bash dry run shows the script's output with its assessment", () => {
    const shown = mount(
      call("bash", { dryRun: true, script: "sed" }, { ...previewed, ...script }),
    ).querySelector("[data-helm-dry-run='previewed']");
    expect(shown?.textContent).toContain("Dry run: nothing changed");
    expect(shown?.textContent).toContain("Assessment: allow");
    expect(shown?.querySelector("[data-helm-bash-output='stdout']")?.textContent).toContain("done");
  });

  test("a failed bash dry run shows its exit code and the writes it did not submit", () => {
    const shown = mount(
      call(
        "bash",
        { dryRun: true, script: "false" },
        {
          ...envelope,
          outcome: "ran",
          ...script,
          exitCode: 2,
          discardedPaths: ["src/a.ts"],
        },
      ),
    ).querySelector("[data-helm-dry-run='ran']");
    expect(shown?.textContent).toContain("The script failed, so its writes were not assessed.");
    expect(shown?.textContent).toContain("Exit code 2");
    expect(shown?.querySelector("[data-helm-bash-discarded]")?.textContent).toContain("src/a.ts");
  });

  test("a bash dry run refused before it ran reads as a refusal", () => {
    const host = mount(call("bash", { dryRun: true, script: "sed" }, refusal));
    expect(host.querySelector("[data-helm-bash-refused='refused']")?.textContent).toContain(
      "KST_HISTORY_STATE_CONFLICT",
    );
    expect(host.querySelector("[data-helm-dry-run]")).toBeNull();
  });
});
