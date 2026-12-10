import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  CATALOG_CAPABILITIES,
  CATALOG_MCP_FRAME_MAX_BYTES,
  createSolidCatalogKnowledgeModule,
  measureSolidCatalogKnowledge,
  PROMPT_BYTE_CEILINGS,
  SolidCatalogKnowledgeError,
  solidCatalogCanonicalKnowledge,
  solidCatalogKnowledge,
} from "../src/solid-roster/knowledge";
import type {
  SolidCatalogEntry,
  SolidCatalogKnowledge,
  SolidCatalogProp,
  SolidCatalogProjection,
  SolidCatalogServingPolicy,
} from "../src/solid-roster/types";
import { solidCatalogFamilyExamples } from "../src/solid-roster/guidance-examples";
import { COMPOSITE_COPIES } from "../src/solid-roster/composite-copies.gen";

const encoder = new TextEncoder();

function bytes(text: string): number {
  return encoder.encode(text).byteLength;
}

function captureKnowledgeError(run: () => unknown): SolidCatalogKnowledgeError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SolidCatalogKnowledgeError);
    return error as SolidCatalogKnowledgeError;
  }
  throw new Error("expected SolidCatalogKnowledgeError");
}

const fullPolicy = {
  prompt: { mode: "full" },
  retrieval: { enabled: true },
  capabilities: CATALOG_CAPABILITIES,
} satisfies SolidCatalogServingPolicy;

const defaultAbridgedPolicy = {
  prompt: { mode: "abridged" },
  retrieval: { enabled: true },
  capabilities: CATALOG_CAPABILITIES,
} satisfies SolidCatalogServingPolicy;

const abridgedPolicy = {
  prompt: {
    mode: "abridged",
    includeEntries: ["family/dialog"],
    includeKinds: ["utility"],
  },
  retrieval: { enabled: true },
  capabilities: CATALOG_CAPABILITIES,
} satisfies SolidCatalogServingPolicy;

const DIRECTORY_ROW = /^- (.+?)(?: \[([^\]]+)\])?(?: — .+)?$/u;
const KNOWLEDGE_DOMAIN = "solid-catalog-knowledge-id-v1";

function parseDirectoryRows(
  text: string,
  projection: SolidCatalogProjection,
): readonly { title: string; id: string }[] {
  return text.split("\n").flatMap((line) => {
    const match = DIRECTORY_ROW.exec(line);
    if (match === null) return [];
    const resolved = projection.guidance(match[2] ?? match[1]!);
    if (!resolved.ok) throw new Error(`directory selector does not resolve: ${line}`);
    return [{ title: match[1]!, id: resolved.section }];
  });
}

function derivedEligibleEntries(knowledge: SolidCatalogKnowledge): readonly SolidCatalogEntry[] {
  const standaloneComponentEntries = new Set(
    knowledge.runtime.components
      .filter((row) => row.family === undefined)
      .map((row) => row.guidanceEntry),
  );
  return knowledge.entries.filter((entry) => {
    if (entry.kind === "family" || entry.kind === "utility") return true;
    return entry.kind === "component" && standaloneComponentEntries.has(entry.id);
  });
}

function recanonicalize(knowledge: SolidCatalogKnowledge): SolidCatalogKnowledge {
  return {
    ...knowledge,
    id: hashCanonicalId(
      "b3:",
      encoder.encode(
        JSON.stringify({
          domain: KNOWLEDGE_DOMAIN,
          schema: knowledge.schema,
          packageSpecifier: knowledge.packageSpecifier,
          api: knowledge.api,
          runtime: knowledge.runtime,
          entries: knowledge.entries,
        }),
      ),
    ),
  };
}

function knowledgeWithExtraEntries(extra: readonly SolidCatalogEntry[]): SolidCatalogKnowledge {
  const cloned = structuredClone(solidCatalogCanonicalKnowledge);
  return recanonicalize({ ...cloned, entries: [...cloned.entries, ...extra] });
}

function knowledgeWithExportProps(
  exportName: string,
  props: readonly SolidCatalogProp[],
): SolidCatalogKnowledge {
  const cloned = structuredClone(solidCatalogCanonicalKnowledge);
  const exports = cloned.api.exports.map((entry) =>
    entry.exportName === exportName ? { ...entry, props } : entry,
  );
  return recanonicalize({ ...cloned, api: { ...cloned.api, exports } });
}

function exportProps(exportName: string): readonly SolidCatalogProp[] {
  return (
    solidCatalogCanonicalKnowledge.api.exports.find((row) => row.exportName === exportName)
      ?.props ?? []
  );
}

const omittedEnabledPolicy = {
  prompt: { mode: "omitted" },
  retrieval: { enabled: true },
  capabilities: CATALOG_CAPABILITIES,
} satisfies SolidCatalogServingPolicy;

const omittedDisabledPolicy = {
  prompt: { mode: "omitted" },
  retrieval: { enabled: false },
  capabilities: CATALOG_CAPABILITIES,
} satisfies SolidCatalogServingPolicy;

describe("solid catalog knowledge module", () => {
  it("exposes one frozen canonical identity and disjoint runtime membership", () => {
    expect(solidCatalogKnowledge.knowledgeId).toBe(solidCatalogCanonicalKnowledge.id);
    // The module trusts the generated id; it must be the canonical hash of the generated content.
    expect(recanonicalize(solidCatalogCanonicalKnowledge).id).toBe(
      solidCatalogCanonicalKnowledge.id,
    );
    expect(solidCatalogKnowledge.runtimeMembership.utilities).toEqual([
      "cn",
      "colorMode",
      "createForm",
      "createMotionValue",
      "createSpring",
      "createTransform",
      "filterBarQueryWhere",
      "focus",
      "getDeepError",
      "getDeepErrorEntries",
      "getDeepErrorEntry",
      "getDeepErrors",
      "getDirtyInput",
      "getDirtyPaths",
      "getErrors",
      "getInput",
      "handleSubmit",
      "insert",
      "isDirty",
      "isEdited",
      "isTouched",
      "isValid",
      "listHref",
      "motion",
      "move",
      "pageTitle",
      "pickDirty",
      "pluralLabel",
      "provideApp",
      "readableLabel",
      "recordHref",
      "remove",
      "replace",
      "reset",
      "setColorMode",
      "setErrors",
      "setInput",
      "showToast",
      "showToastPromise",
      "submit",
      "swap",
      "useField",
      "useFieldArray",
      "useScroll",
      "useSidebar",
      "v",
      "validate",
      "validateFormStep",
    ]);
    expect(solidCatalogKnowledge.runtimeMembership.components).not.toContain("cn");
    expect(Object.isFrozen(solidCatalogKnowledge.runtimeMembership)).toBe(true);
    expect(Object.isFrozen(solidCatalogKnowledge.runtimeMembership.components)).toBe(true);
  });

  it("renders every full entry, example and declaration exactly once", () => {
    const text = solidCatalogKnowledge.project(fullPolicy).promptText;
    for (const row of solidCatalogCanonicalKnowledge.api.declarations) {
      expect(text.split(row.text).length - 1, row.id).toBe(1);
    }
    for (const entry of solidCatalogCanonicalKnowledge.entries) {
      expect(text.split(`## ${entry.id}\n`).length - 1, entry.id).toBe(1);
    }
    for (const source of Object.values(solidCatalogFamilyExamples)) {
      expect(text.split(source.trim()).length - 1).toBe(1);
    }
  });

  it("keeps abridged output compact while expanding only selected entries", () => {
    const text = solidCatalogKnowledge.project(abridgedPolicy).promptText;
    expect(text).toContain("family/dialog");
    expect(text).toContain("DialogTrigger as={Button}");
    expect(text).toContain("utility/cn");
    expect(text).toContain("ClassValue");
    expect(text).not.toContain("ButtonPropDetails");
    expect(bytes(text)).toBeLessThanOrEqual(PROMPT_BYTE_CEILINGS.abridged);
  });

  it("makes the compact family card copyable without embedding member APIs", () => {
    const result = solidCatalogKnowledge.project(omittedEnabledPolicy).guidance("family/dialog");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain("DialogTrigger as={Button}");
    expect(result.text).toContain("DialogContent");
    expect(result.text).not.toContain("### api");
    expect(result.text).not.toContain("ButtonPublicProps");
  });

  it("serves the exact verified source for every catalog family", () => {
    const families = solidCatalogCanonicalKnowledge.entries.filter(
      (entry) => entry.kind === "family",
    );
    expect(Object.keys(solidCatalogFamilyExamples).sort()).toEqual(
      families.map((entry) => entry.id).sort(),
    );
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    for (const family of families) {
      const source = solidCatalogFamilyExamples[family.id];
      expect(family.examples, family.id).toEqual([source]);
      const served = projection.guidance(family.id);
      expect(served.ok, family.id).toBe(true);
      if (!served.ok) throw new Error(`missing ${family.id}`);
      expect(served.text, family.id).toContain(source!.trim());
    }
  });

  it("expands full retrieval for every entry kind with deduplicated declarations", () => {
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    const component = projection.guidance("component/button/full");
    expect(component.ok).toBe(true);
    if (component.ok) {
      expect(component.text).toContain("ButtonPublicProps");
      expect(component.text.split("export declare const Button:").length - 1).toBe(1);
    }
    const utility = projection.guidance("utility/cn/full");
    expect(utility.ok).toBe(true);
    if (utility.ok) {
      expect(utility.text).toContain('import("clsx").ClassValue[]');
      expect(utility.text.split("export declare const cn:").length - 1).toBe(1);
    }
    const example = projection.guidance("example/dialog-minimal/full");
    expect(example.ok).toBe(true);
    if (example.ok) {
      expect(example.text).toContain("export function DialogExample");
      expect(example.text).toContain("DialogContentPublicProps");
      expect(example.text.split("export function DialogExample").length - 1).toBe(1);
      expect(example.text.split("export type DialogContentPublicProps").length - 1).toBe(1);
    }
    expect(projection.guidance("component/missing/full")).toMatchObject({
      ok: false,
      reason: "unknown",
      section: "component/missing/full",
    });
  });

  it("serves each view composite's copy text by exact section only", () => {
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    expect(projection.copySections).toEqual([
      "component/RecordDetailView/source",
      "component/record-detail-view/source",
      "component/RecordListView/source",
      "component/record-list-view/source",
    ]);
    // The entry id's form, as `/full` sections are named, is an alias.
    expect(projection.guidance("component/record-list-view/source")).toMatchObject({
      ok: true,
      text: COMPOSITE_COPIES.RecordListView,
    });
    for (const name of ["RecordDetailView", "RecordListView"]) {
      const served = projection.guidance(`component/${name}/source`);
      expect(served).toEqual({
        ok: true,
        section: `component/${name}/source`,
        text: COMPOSITE_COPIES[name],
      });
      if (!served.ok) continue;
      expect(served.text).toContain(`export { ${name} };`);
      expect(served.text).toMatch(/ from "karst\/catalog";/u);
      expect(served.text).not.toMatch(/ from "\.{1,2}\//u);
    }
    expect(COMPOSITE_COPIES.RecordDetailView).toContain('import { Title } from "@solidjs/meta";');
    for (const section of ["component/Button/source", "component/button/source"]) {
      expect(projection.guidance(section)).toMatchObject({ ok: false, reason: "unknown", section });
    }
    // Neither the prompt, the directory nor the index carries the text or names the section.
    const index = projection.guidance();
    const prompts = [
      solidCatalogKnowledge.project(defaultAbridgedPolicy).promptText,
      index.ok ? index.text : "",
    ];
    for (const text of prompts) {
      expect(text).not.toContain("/source");
      expect(text).not.toContain("const RecordListView = (props");
    }
  });

  it("resolves exact ids and export aliases and reports unknown or ambiguous sections", () => {
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    expect(projection.guidance("Button")).toMatchObject({ ok: true, section: "component/button" });
    expect(projection.guidance("cn")).toMatchObject({ ok: true, section: "utility/cn" });
    expect(projection.guidance("dialog")).toEqual({
      ok: false,
      reason: "ambiguous",
      section: "dialog",
      candidates: ["component/dialog", "family/dialog"],
    });
    const unknown = projection.guidance("missing");
    expect(unknown).toMatchObject({ ok: false, reason: "unknown", section: "missing" });
    if (!unknown.ok) expect(unknown.available).toContain("family/dialog");
  });

  it("disables retrieval independently from omitted prompt delivery", () => {
    const projection = solidCatalogKnowledge.project(omittedDisabledPolicy);
    expect(projection.promptText).toBe("");
    expect(projection.guidance()).toEqual({ ok: false, reason: "disabled", section: "" });
    expect(projection.guidance("component/button")).toEqual({
      ok: false,
      reason: "disabled",
      section: "component/button",
    });
  });

  it("snapshots and canonicalizes mutable serving policy once", () => {
    const includeEntries = ["family/dialog"];
    const includeKinds = ["utility", "utility"];
    const policy = {
      prompt: { mode: "abridged" as const, includeEntries, includeKinds },
      retrieval: { enabled: true },
      capabilities: CATALOG_CAPABILITIES,
    };
    const projection = solidCatalogKnowledge.project(policy);
    expect(Object.isFrozen(projection)).toBe(true);
    includeEntries.push("component/button");
    includeKinds.length = 0;
    policy.retrieval.enabled = false;
    expect(projection.id).toBe(solidCatalogKnowledge.project(abridgedPolicy).id);
    expect(projection.promptText).toBe(solidCatalogKnowledge.project(abridgedPolicy).promptText);
    expect(projection.guidance("component/button").ok).toBe(true);
  });

  it("refuses malformed policies and unknown configured selectors with typed repair", () => {
    const invalid = captureKnowledgeError(() =>
      solidCatalogKnowledge.project({
        prompt: { mode: "full" },
        retrieval: { enabled: true },
        capabilities: CATALOG_CAPABILITIES,
        extra: true,
      } as SolidCatalogServingPolicy),
    );
    expect(invalid.reason).toBe("invalid-policy");
    expect(invalid.repair.path).toBe("policy.extra");

    const entry = captureKnowledgeError(() =>
      solidCatalogKnowledge.project({
        prompt: { mode: "abridged", includeEntries: ["missing"] },
        retrieval: { enabled: true },
        capabilities: CATALOG_CAPABILITIES,
      }),
    );
    expect(entry.reason).toBe("unknown-entry");
    expect(entry.repair.available).toContain("component/button");

    const kind = captureKnowledgeError(() =>
      solidCatalogKnowledge.project({
        prompt: { mode: "abridged", includeKinds: ["pattern"] },
        retrieval: { enabled: true },
        capabilities: CATALOG_CAPABILITIES,
      }),
    );
    expect(kind.reason).toBe("unknown-kind");
    expect(kind.repair.requested).toBe("pattern");
    expect(Object.isFrozen(kind.repair)).toBe(true);
  });

  it("withholds entries whose required capability the policy does not hold", () => {
    const required = solidCatalogCanonicalKnowledge.entries.filter(
      (entry) => entry.requires !== undefined,
    );
    expect(required.map((entry) => [entry.id, entry.requires])).toEqual([
      ["component/invite-form", "authEnabled"],
      ["component/sign-in-form", "authEnabled"],
      ["component/user-menu-view", "authEnabled"],
    ]);
    const ids = new Set(required.map((entry) => entry.id));
    const held = solidCatalogKnowledge.project(defaultAbridgedPolicy);
    const withheld = solidCatalogKnowledge.project({ ...defaultAbridgedPolicy, capabilities: [] });
    // The knowledge, and so the membership surface it pins, is the same; the policy id is not.
    expect(withheld.knowledgeId).toBe(held.knowledgeId);
    expect(withheld.id).not.toBe(held.id);
    expect(solidCatalogKnowledge.runtimeMembership.components).toEqual(
      expect.arrayContaining(required.map((entry) => entry.title)),
    );
    for (const entry of required) {
      const row = new RegExp(`^- ${entry.title}( |$)`, "mu");
      expect(held.promptText, entry.id).toMatch(row);
      expect(withheld.promptText, entry.id).not.toMatch(row);
      for (const section of [entry.id, entry.title, `${entry.id}/full`]) {
        expect(held.guidance(section).ok, section).toBe(true);
        const miss = withheld.guidance(section);
        expect(miss, section).toMatchObject({ ok: false, reason: "unknown" });
        expect(miss.ok === false && miss.available, section).not.toContain(entry.id);
      }
    }
    const index = withheld.guidance();
    expect(index.ok && [...ids].some((id) => index.text.includes(id))).toBe(false);
    expect(withheld.served.entries).toHaveLength(
      solidCatalogCanonicalKnowledge.entries.length - ids.size,
    );
    for (const entry of withheld.served.entries)
      expect(
        entry.relatedEntries.filter((id) => ids.has(id)),
        entry.id,
      ).toEqual([]);
  });

  it("refuses a policy without capabilities or with an unknown one", () => {
    const missing = captureKnowledgeError(() =>
      solidCatalogKnowledge.project({
        prompt: { mode: "omitted" },
        retrieval: { enabled: true },
      } as unknown as SolidCatalogServingPolicy),
    );
    expect(missing.reason).toBe("invalid-policy");
    expect(missing.repair.path).toBe("policy.capabilities");
    const unknown = captureKnowledgeError(() =>
      solidCatalogKnowledge.project({
        ...omittedEnabledPolicy,
        capabilities: ["storageEnabled"],
      } as unknown as SolidCatalogServingPolicy),
    );
    expect(unknown.repair).toMatchObject({
      path: "policy.capabilities",
      requested: "storageEnabled",
      available: ["authEnabled"],
    });
  });

  it("refuses measured output that exceeds the selected complete-frame ceiling", () => {
    const error = captureKnowledgeError(() =>
      measureSolidCatalogKnowledge(solidCatalogCanonicalKnowledge, 1),
    );
    expect(error.reason).toBe("prompt-overflow");
    expect(error.repair.actualBytes).toBeGreaterThan(1);
    expect(error.repair.limitBytes).toBe(1);
  });

  it("refuses a complete retrieval frame instead of truncating it", () => {
    const constrained = createSolidCatalogKnowledgeModule(
      solidCatalogCanonicalKnowledge,
      1,
    ).project(omittedEnabledPolicy);
    const error = captureKnowledgeError(() => constrained.guidance("example/dialog-minimal/full"));
    expect(error.reason).toBe("guidance-overflow");
    expect(error.repair.requested).toBe("example/dialog-minimal/full");
    expect(error.repair.actualBytes).toBeGreaterThan(1);
    expect(error.repair.limitBytes).toBe(1);
  });

  it("keeps complete prompts below the project MCP frame ceiling", () => {
    expect(CATALOG_MCP_FRAME_MAX_BYTES).toBe(64 * 1024 * 1024);
    expect(PROMPT_BYTE_CEILINGS).toEqual({
      full: CATALOG_MCP_FRAME_MAX_BYTES,
      abridged: CATALOG_MCP_FRAME_MAX_BYTES,
      omitted: 0,
    });
    expect(bytes(solidCatalogKnowledge.project(fullPolicy).promptText)).toBeLessThanOrEqual(
      PROMPT_BYTE_CEILINGS.full,
    );
  });

  it("renders a derived discovery directory instead of the exhaustive index by default", () => {
    const projection = solidCatalogKnowledge.project(defaultAbridgedPolicy);
    const eligible = derivedEligibleEntries(solidCatalogCanonicalKnowledge);
    const rows = parseDirectoryRows(projection.promptText, projection);
    const rowIds = rows.map((row) => row.id);
    expect(projection.promptText.startsWith("# karst/catalog\n")).toBe(true);
    expect(projection.promptText).toContain("Sheet [family/sheet] — edge-mounted dialog panel");
    expect(projection.promptText).toContain("\n- Button\n");
    expect([...rowIds].sort()).toEqual([...eligible.map((entry) => entry.id)].sort());
    expect(rows).toHaveLength(eligible.length);
    expect(new Set(rowIds).size).toBe(rows.length);
    const familyMemberIds = solidCatalogCanonicalKnowledge.runtime.components
      .filter((row) => row.family !== undefined)
      .map((row) => row.guidanceEntry);
    for (const id of familyMemberIds) {
      expect(rowIds, id).not.toContain(id);
    }
    for (const row of rows) {
      const entry = solidCatalogCanonicalKnowledge.entries.find(
        (candidate) => candidate.id === row.id,
      );
      expect(entry, row.id).toBeDefined();
      expect(row.title, row.id).toBe(entry?.title);
      const resolved = projection.guidance(row.id);
      expect(resolved.ok, row.id).toBe(true);
    }
    // Review target: approximately 4.5 KiB.
    expect(bytes(projection.promptText)).toBeLessThan(4.5 * 1024);
  });

  it("prioritizes common entries before other families and utilities", () => {
    const text = solidCatalogKnowledge.project(defaultAbridgedPolicy).promptText;
    expect(text.indexOf("- Button\n")).toBeLessThan(
      text.indexOf("- Text Field [family/text-field]"),
    );
    expect(text.indexOf("- Dialog [family/dialog]")).toBeLessThan(
      text.indexOf("- Table [family/table]"),
    );
    expect(text.indexOf("- Chart\n")).toBeLessThan(text.indexOf("- cn —"));
  });

  it("places unlisted eligible non-utilities in More sorted by id", () => {
    const knowledge = knowledgeWithExtraEntries([
      {
        id: "family/zzz-unlisted",
        kind: "family",
        title: "Zzz Unlisted",
        description: "Synthetic unlisted family.",
        relatedEntries: [],
        guidance: "",
        examples: [],
      },
      {
        id: "family/aaa-unlisted",
        kind: "family",
        title: "Aaa Unlisted",
        description: "Synthetic unlisted family.",
        relatedEntries: [],
        guidance: "",
        examples: [],
      },
    ] satisfies readonly SolidCatalogEntry[]);
    const projection = createSolidCatalogKnowledgeModule(knowledge).project(defaultAbridgedPolicy);
    const more = projection.promptText.split("## More\n")[1]?.split("\n\n")[0];
    const moreIds = parseDirectoryRows(more ?? "", projection).map((row) => row.id);
    expect(moreIds).toContain("family/aaa-unlisted");
    expect(moreIds).toContain("family/zzz-unlisted");
    expect(moreIds).toEqual([...moreIds].sort());
    const rows = parseDirectoryRows(projection.promptText, projection);
    expect(rows.filter((row) => row.id === "family/aaa-unlisted")).toHaveLength(1);
    expect(rows.filter((row) => row.id === "family/zzz-unlisted")).toHaveLength(1);
    expect(projection.guidance("family/aaa-unlisted").ok).toBe(true);
    expect(projection.guidance("family/zzz-unlisted").ok).toBe(true);
  });

  it("renders explicit abridged expansions before the final directory", () => {
    const text = solidCatalogKnowledge.project(abridgedPolicy).promptText;
    const familyAt = text.indexOf("## family/dialog\n");
    const directoryAt = text.indexOf("# karst/catalog\n");
    expect(familyAt).toBe(0);
    expect(directoryAt).toBeGreaterThan(familyAt);
    expect(text.lastIndexOf("# karst/catalog\n")).toBe(directoryAt);
    expect(text.slice(directoryAt)).toContain("- Dialog [family/dialog]");
    expect(text.slice(directoryAt)).not.toContain("- DialogContent [component/dialog-content]");
  });

  it("keeps omitted empty and the retrieved index exhaustive", () => {
    expect(solidCatalogKnowledge.project(omittedEnabledPolicy).promptText).toBe("");
    expect(solidCatalogKnowledge.project(omittedDisabledPolicy).promptText).toBe("");
    const index = solidCatalogKnowledge.project(omittedEnabledPolicy).guidance();
    expect(index.ok).toBe(true);
    if (!index.ok) return;
    const lines = index.text.split("\n");
    expect(lines[0]).toBe("# karst/catalog");
    expect(lines).toHaveLength(1 + solidCatalogCanonicalKnowledge.entries.length);
    for (const entry of solidCatalogCanonicalKnowledge.entries) {
      expect(index.text).toContain(
        `- ${entry.id} [${entry.kind}] ${entry.title} — ${entry.description}`,
      );
    }
  });

  it("limits component and utility full retrieval to that entry's own declarations", () => {
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    const detail = projection.guidance("component/dialog-content");
    const full = projection.guidance("component/dialog-content/full");
    expect(detail.ok).toBe(true);
    expect(full.ok).toBe(true);
    if (!detail.ok || !full.ok) return;
    expect(full.text).not.toBe(detail.text);
    expect(detail.text).toContain("### props");
    expect(detail.text).not.toContain("### api");
    expect(detail.text).not.toContain("export type DialogContentPublicProps");
    expect(full.text).toContain("DialogContentPublicProps");
    expect(full.text).toContain("DialogContentPropDetails");
    expect(full.text).toContain("onFocusOutside?");
    expect(full.text).not.toContain("ButtonPublicProps");
    expect(full.text).not.toContain("DialogHeaderPropDetails");
    expect(full.text).not.toContain("DialogTriggerPublicProps");
    expect(full.text).not.toContain("DialogTitlePropDetails");
    const utility = projection.guidance("utility/cn/full");
    const utilityDetail = projection.guidance("utility/cn");
    expect(utility.ok).toBe(true);
    expect(utilityDetail.ok).toBe(true);
    if (utility.ok && utilityDetail.ok) {
      expect(utility.text).toBe(utilityDetail.text);
    }
    const family = projection.guidance("family/dialog/full");
    expect(family.ok).toBe(true);
    if (!family.ok) return;
    expect(family.text.split("export type DialogContentPublicProps").length - 1).toBe(1);
    expect(family.text.split("DialogHeaderPropDetails").length - 1).toBe(1);
    expect(family.text.split("DialogTriggerPublicProps").length - 1).toBe(1);
  });

  it("teaches ordinary component retrieval with a focused prop summary", () => {
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    const button = projection.guidance("component/button");
    expect(button.ok).toBe(true);
    if (!button.ok) return;
    expect(button.text).toContain("### props");
    expect(button.text).toContain(
      "Focused prop summary; retrieve `component/button/full` for complete declarations and referenced types.",
    );
    expect(button.text).toContain("```ts\n");
    expect(button.text).toMatch(/^variant\?: /mu);
    expect(button.text).toContain('"default"');
    expect(button.text).toContain('"ghost"');
    expect(button.text).toMatch(/^class\?: /mu);
    expect(button.text).toMatch(/^as\?: /mu);
    expect(button.text).not.toMatch(/^onClick\?: /mu);
    expect(button.text).not.toContain("### api");
    expect(button.text).not.toContain("ButtonPublicProps");
    expect(button.text).toContain("## component/button\n");
    const names = exportProps("Button").map((row) => row.name);
    expect(names).toEqual(
      [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
    );
  });

  it("keeps inherited library props and local HTML overrides in ordinary DialogContent detail", () => {
    const result = solidCatalogKnowledge
      .project(omittedEnabledPolicy)
      .guidance("component/dialog-content");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toMatch(/^onEscapeKeyDown\?: /mu);
    expect(result.text).toMatch(/^onFocusOutside\?: /mu);
    expect(result.text).toMatch(/^class\?: /mu);
    expect(result.text).not.toMatch(/^onClick\?: /mu);
    expect(result.text).not.toContain("export type DialogContentPublicProps");
    expect(result.text).not.toContain("ButtonPublicProps");
  });

  it("keeps Table's declared children while excluding generic JSX and DOM attributes", () => {
    const projection = solidCatalogKnowledge.project(omittedEnabledPolicy);
    const detail = projection.guidance("component/table");
    const full = projection.guidance("component/table/full");
    expect(detail.ok).toBe(true);
    expect(full.ok).toBe(true);
    if (!detail.ok || !full.ok) return;
    expect(detail.text).toMatch(/^children\?: /mu);
    expect(detail.text).not.toMatch(/^class\?: /mu);
    expect(detail.text).not.toMatch(/^onClick\?: /mu);
    expect(detail.text).not.toMatch(/^style\?: /mu);
    expect(exportProps("Table").map((row) => row.name)).toEqual(["children"]);
    expect(bytes(detail.text)).toBeLessThan(bytes(full.text) / 4);
    expect(full.text).toContain("TablePublicProps");
    expect(full.text).toContain("TablePropDetails");
    expect(full.text).toContain("class?");
  });

  it("keeps unknown-origin props and quotes non-identifier names in the focused fence", () => {
    const knowledge = knowledgeWithExportProps("Button", [
      { name: "mystery", optional: false, type: "number", kind: "number" },
      { name: "data-foo", optional: true, type: "string", kind: "other" },
    ]);
    const result = createSolidCatalogKnowledgeModule(knowledge)
      .project(omittedEnabledPolicy)
      .guidance("component/button");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain('```ts\nmystery: number;\n"data-foo"?: string;\n```');
    expect(result.text).not.toContain("No component-specific props.");
  });

  it("leaves the full corpus and family/full on complete APIs without summary duplicates", () => {
    const projection = solidCatalogKnowledge.project(fullPolicy);
    expect(projection.promptText).not.toContain("Focused prop summary");
    expect(projection.promptText).not.toContain("No component-specific props.");
    expect(projection.promptText).toContain("ButtonPublicProps");
    expect(projection.promptText).toContain("TablePropDetails");
    const family = solidCatalogKnowledge
      .project(omittedEnabledPolicy)
      .guidance("family/dialog/full");
    expect(family.ok).toBe(true);
    if (!family.ok) return;
    expect(family.text).not.toContain("Focused prop summary");
    expect(family.text).toContain("DialogContentPublicProps");
    expect(family.text).toContain("DialogHeaderPropDetails");
    expect(family.text).toContain("DialogTriggerPublicProps");
    const buttonFull = solidCatalogKnowledge
      .project(omittedEnabledPolicy)
      .guidance("component/button/full");
    expect(buttonFull.ok).toBe(true);
    if (!buttonFull.ok) return;
    expect(buttonFull.text).not.toContain("Focused prop summary");
    expect(buttonFull.text).toContain("ButtonPublicProps");
    expect(buttonFull.text).not.toContain("DialogContentPublicProps");
  });

  it.each([
    ["Button", "ref"],
    ["AccordionTrigger", "onClick"],
  ])(
    "keeps %s.%s summary type names identical to full prop declarations",
    (exportName, propName) => {
      const prop = exportProps(exportName).find((row) => row.name === propName);
      expect(prop).toBeDefined();
      if (prop === undefined) throw new Error(`missing ${exportName}.${propName}`);
      expect(prop.type).toContain("CatalogType_");
      const full = solidCatalogCanonicalKnowledge.api.declarations.find(
        (row) => row.id === `${exportName}PropDetails`,
      );
      expect(full?.text).toContain(`${propName}${prop.optional ? "?" : ""}: ${prop.type};`);
    },
  );

  it.each(["entry export", "export row", "prop summary"] as const)(
    "refuses missing component %s metadata instead of teaching an empty prop set",
    (missing) => {
      const cloned = structuredClone(solidCatalogCanonicalKnowledge);
      const exports = cloned.api.exports.flatMap((row) => {
        if (row.exportName !== "Button") return [row];
        if (missing === "export row") return [];
        if (missing === "prop summary") {
          const { props: _props, ...withoutProps } = row;
          return [withoutProps];
        }
        return [row];
      });
      const entries = cloned.entries.map((entry) =>
        entry.id === "component/button" && missing === "entry export"
          ? { ...entry, apiExports: [] }
          : entry,
      );
      const knowledge = recanonicalize({ ...cloned, entries, api: { ...cloned.api, exports } });
      const projection = createSolidCatalogKnowledgeModule(knowledge).project(omittedEnabledPolicy);
      const error = captureKnowledgeError(() => projection.guidance("component/button"));
      expect(error.reason).toBe("invalid-knowledge");
      expect(error.repair.requested).toBe("component/button");
    },
  );
});
