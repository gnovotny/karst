import { describe, expect, it, vi } from "vitest";
import type { ClientRevisionBootDiagnostic } from "@karst/atlas";
import { createLocalPreviewStylesV1 } from "../src/local-preview-styles";
import type { ProgramStylesResponseV1, ProgramWireDiagnosticV1 } from "../src/program-protocol";
import { createProgramStyleRegistry, ProgramStyleRefusal } from "../src/program-style-registry";
import { entry, index, payload, Sheet } from "./program-style-fixtures";

const covered = entry("text-xl", 5);
const amber = entry("bg-amber-200", 2);
const w13 = entry("w-13", 2);

/** The server: one rule per requested class, none for a partly typed one (trailing `-`). */
const answer = (epochId: string, classes: readonly string[]): ProgramStylesResponseV1 => ({
  ok: true,
  styles: {
    ...payload(classes.filter((name) => !name.endsWith("-")).map((name) => entry(name, 2))),
    candidates: classes,
    epochId,
  },
});
type Send = (epochId: string, classes: readonly string[]) => Promise<ProgramStylesResponseV1>;

async function setup(send: Send = async (epochId, classes) => answer(epochId, classes)) {
  const registry = createProgramStyleRegistry();
  const sheet = new Sheet([covered.css]);
  const refresh = vi.fn(async (epochId: string, classes: readonly string[]) => {
    const response = answer(epochId, classes);
    if (!response.ok) throw new Error("unreachable");
    return response.styles;
  });
  (await registry.prepareRelease(sheet, index("epoch-1", [covered]), refresh)).commit();
  const reports: ClientRevisionBootDiagnostic[] = [];
  const styles = createLocalPreviewStylesV1({
    registry,
    report: (diagnostic) => reports.push(diagnostic),
  });
  const release = { epochId: "epoch-1", send: vi.fn(send) };
  return { registry, sheet, refresh, reports, styles, release };
}

/** An answer held until the test lets it go. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe("local preview styles", () => {
  it("requests only the tokens the sheet lacks and inserts their rules", async () => {
    const { sheet, styles, release, reports } = await setup();
    await styles.style({}, ["text-xl", "bg-amber-200", "bg-amber-200", ""], release);
    expect(release.send).toHaveBeenCalledExactlyOnceWith("epoch-1", ["bg-amber-200"]);
    expect(sheet.text()).toEqual([amber.css, covered.css]);
    expect(reports).toEqual([]);
  });

  it("does not request a token the registry already has, and re-inserts it for a new candidate", async () => {
    const { sheet, styles, release } = await setup();
    const first = {};
    await styles.style(first, ["bg-amber-200"], release);
    styles.end(first);
    expect(sheet.text()).toEqual([covered.css]);
    const second = {};
    await styles.style(second, ["text-xl", "bg-amber-200"], release);
    expect(release.send).toHaveBeenCalledOnce();
    expect(sheet.text()).toEqual([amber.css, covered.css]);
    // The candidate's next value drops the token: its rule goes.
    await styles.style(second, ["text-xl"], release);
    expect(sheet.text()).toEqual([covered.css]);
  });

  it("inserts nothing for a partly typed token and does not ask for it again", async () => {
    const { sheet, styles, release, reports } = await setup();
    const candidate = {};
    await styles.style(candidate, ["bg-amber-"], release);
    expect(sheet.text()).toEqual([covered.css]);
    await styles.style(candidate, ["bg-amber-", "w-13"], release);
    expect(release.send.mock.calls).toEqual([
      ["epoch-1", ["bg-amber-"]],
      ["epoch-1", ["w-13"]],
    ]);
    expect(sheet.text()).toEqual([w13.css, covered.css]);
    expect(reports).toEqual([]);
  });
});

/** A project sheet with no rules at all: the release published no project CSS. */
class EmptySheet extends Sheet {
  constructor() {
    super();
    this.cssRules.splice(0);
  }
  override insertRule(css: string, index = this.cssRules.length): number {
    if (!css.startsWith("@layer utilities")) return super.insertRule(css, index);
    this.cssRules.splice(index, 0, this.layer);
    return index;
  }
}

describe("local preview styles on an unselected project", () => {
  it("requests and inserts nothing, while a program still gets its rule", async () => {
    // No stylesheet is selected: the release's sheet is empty and its epoch is the program
    // default corpus, which answers `bg-amber-200`. The saved release would not hold it.
    const registry = createProgramStyleRegistry();
    const sheet = new EmptySheet();
    (await registry.prepareRelease(sheet, index("epoch-default"), vi.fn())).commit();
    const reports: ClientRevisionBootDiagnostic[] = [];
    const styles = createLocalPreviewStylesV1({
      registry,
      report: (diagnostic) => reports.push(diagnostic),
    });
    const release = {
      epochId: "epoch-default",
      send: vi.fn<Send>(async (epochId, classes) => answer(epochId, classes)),
    };
    const candidate = {};
    await styles.style(candidate, ["bg-amber-200"], release);
    expect(release.send).not.toHaveBeenCalled();
    expect(sheet.text()).toEqual([]);
    expect(reports).toEqual([]);
    const program = {};
    (await registry.beginRevision(program, payload([w13], "epoch-default"))).commit();
    expect(sheet.text()).toEqual([w13.css]);
    styles.end(candidate);
    expect(sheet.text()).toEqual([w13.css]);
  });
});

describe("local preview style refusals", () => {
  const refusal = (
    code: string,
    id: string,
    params: ProgramWireDiagnosticV1["repair"]["params"],
  ): ProgramWireDiagnosticV1 => ({
    code,
    fault: "system",
    message: `${code} refused`,
    repair: { id, params },
  });
  const refused =
    (diagnostic: ProgramWireDiagnosticV1): Send =>
    async (epochId, classes) =>
      classes.includes("bg-amber-200")
        ? { ok: false, diagnostics: [diagnostic] }
        : answer(epochId, classes);
  const otherEpoch: Send = async (epochId, classes) =>
    classes.includes("bg-amber-200") ? answer("epoch-2", classes) : answer(epochId, classes);
  it.each([
    [
      "KST_STYLE_EPOCH_MISMATCH",
      "retry-after",
      refused(
        refusal("KST_STYLE_EPOCH_MISMATCH", "retry-after", {
          reason: "style-epoch-mismatch",
          epochId: "epoch-1",
          currentEpochId: "epoch-2",
        }),
      ),
    ],
    ["KST_STYLE_EPOCH_MISMATCH", "retry-after", otherEpoch],
    [
      "KST_STYLESHEET_SYNTAX_INVALID",
      "fix-stylesheet-syntax",
      refused(
        refusal("KST_STYLESHEET_SYNTAX_INVALID", "fix-stylesheet-syntax", {
          reason: "utility-without-rule",
          utility: "bg-amber-200",
        }),
      ),
    ],
    [
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      "report-system-fault",
      refused(
        refusal("KST_STYLE_TRANSFER_INVARIANT_BROKEN", "report-system-fault", {
          component: "program-style-epoch",
          phase: "compile",
        }),
      ),
    ],
  ])(
    "%s %s leaves the requested tokens unstyled, keeps the others and reports",
    async (code, repairId, send) => {
      const { sheet, styles, release, reports } = await setup(send);
      const candidate = {};
      await styles.style(candidate, ["w-13"], release);
      await expect(
        styles.style(candidate, ["w-13", "bg-amber-200"], release),
      ).resolves.toBeUndefined();
      expect(sheet.text()).toEqual([w13.css, covered.css]);
      expect(reports).toEqual([expect.objectContaining({ code, repairId })]);
    },
  );

  it("reports when a later release cannot style the candidate's classes", async () => {
    const { registry, styles, release, reports } = await setup();
    await styles.style({}, ["bg-amber-200"], release);
    const successor = new Sheet();
    const diagnostic = refusal("KST_STYLESHEET_SYNTAX_INVALID", "fix-stylesheet-syntax", {
      reason: "utility-without-rule",
      utility: "bg-amber-200",
    });
    (
      await registry.prepareRelease(successor, index("epoch-2"), async () => {
        throw new ProgramStyleRefusal([diagnostic]);
      })
    ).commit();
    expect(successor.text()).toEqual([]);
    expect(reports).toEqual([expect.objectContaining({ code: "KST_STYLESHEET_SYNTAX_INVALID" })]);
  });
});

describe("superseded local preview style answers", () => {
  it("drops an answer for a candidate a newer one superseded, refused or not", async () => {
    const held = gate();
    const { sheet, styles, release, reports } = await setup(async (epochId, classes) => {
      if (classes.includes("bg-amber-200")) {
        await held.opened;
        return { ok: false, diagnostics: [] };
      }
      return answer(epochId, classes);
    });
    const late = styles.style({}, ["bg-amber-200"], release);
    await styles.style({}, ["w-13"], release);
    held.open();
    await late;
    expect(sheet.text()).toEqual([w13.css, covered.css]);
    expect(reports).toEqual([]);
  });

  it("drops an answer for a candidate that ended", async () => {
    const held = gate();
    const { sheet, styles, release } = await setup(async (epochId, classes) => {
      await held.opened;
      return answer(epochId, classes);
    });
    const candidate = {};
    const late = styles.style(candidate, ["bg-amber-200"], release);
    styles.end(candidate);
    held.open();
    await late;
    expect(sheet.text()).toEqual([covered.css]);
  });

  it("rolls back an answer that waited behind a release which ended its candidate", async () => {
    const held = gate();
    const { registry, refresh, styles, release } = await setup(async (epochId, classes) => {
      await held.opened;
      return answer(epochId, classes);
    });
    const candidate = {};
    const late = styles.style(candidate, ["bg-amber-200"], release);
    const successor = new Sheet([covered.css]);
    const preparing = await registry.prepareRelease(
      successor,
      index("epoch-1", [covered]),
      refresh,
    );
    // The answer arrives while the release's styles prepare; beginRevision waits.
    held.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(successor.text()).toEqual([covered.css]);
    // The release commits and ends the candidate in the same task.
    preparing.commit();
    styles.end(candidate);
    await late;
    expect(successor.text()).toEqual([covered.css]);
    // Nothing stayed counted: a new candidate's rule goes when it ends.
    const next = {};
    await styles.style(next, ["bg-amber-200"], release);
    expect(successor.text()).toEqual([amber.css, covered.css]);
    styles.end(next);
    expect(successor.text()).toEqual([covered.css]);
  });
});

describe("local preview rules when the candidate ends", () => {
  it("removes the candidate's rules", async () => {
    const { sheet, styles, release } = await setup();
    const candidate = {};
    await styles.style(candidate, ["bg-amber-200", "w-13"], release);
    expect(sheet.text()).toEqual([amber.css, w13.css, covered.css]);
    styles.end(candidate);
    expect(sheet.text()).toEqual([covered.css]);
  });

  it("keeps the class when the installed release's sheet now holds it", async () => {
    const { registry, refresh, styles, release } = await setup();
    const candidate = {};
    await styles.style(candidate, ["bg-amber-200"], release);
    // The saved release's sheet covers the class itself.
    const saved = new Sheet([amber.css, covered.css]);
    (await registry.prepareRelease(saved, index("epoch-1", [amber, covered]), refresh)).commit();
    expect(saved.text()).toEqual([amber.css, covered.css]);
    styles.end(candidate);
    expect(saved.text()).toEqual([amber.css, covered.css]);
    expect(refresh).not.toHaveBeenCalled();
  });
});
