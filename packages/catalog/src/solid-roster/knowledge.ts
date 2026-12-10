import { hashCanonicalId } from "@karst/crypto";

import { knowledge as generatedKnowledge } from "./knowledge.gen";
import { COMPOSITE_COPIES } from "./composite-copies.gen";
import { catalogEntries } from "./catalog-entries.gen";
import { CATALOG_DIRECTORY_SECTIONS, catalogDirectoryPlacements } from "./catalog-entry";
import { PUBLIC_UTILITY_EXPORTS } from "./public-surface";
import type {
  CatalogCapability,
  CatalogGuidanceResult,
  SolidCatalogEntry,
  SolidCatalogKnowledge,
  SolidCatalogKnowledgeModule,
  SolidCatalogProjection,
  SolidCatalogProjectionFailure,
  SolidCatalogProjectionFailureReason,
  SolidCatalogProp,
  SolidCatalogServingPolicy,
} from "./types";

const KNOWLEDGE_DOMAIN = "solid-catalog-knowledge-id-v1";
const PROJECTION_DOMAIN = "solid-catalog-projection-id-v1";
export const CATALOG_MCP_FRAME_MAX_BYTES = 64 * 1024 * 1024;
const PROMPT_BYTE_CEILINGS = Object.freeze({
  full: CATALOG_MCP_FRAME_MAX_BYTES,
  abridged: CATALOG_MCP_FRAME_MAX_BYTES,
  omitted: 0,
});
const ENTRY_KINDS = new Set(["component", "family", "utility", "composite", "crud", "example"]);
/** Every capability an entry may require; a policy holding all of them withholds nothing. */
export const CATALOG_CAPABILITIES: readonly CatalogCapability[] = Object.freeze(["authEnabled"]);

/**
 * Each view composite's copy text, its source as a project module, by section to export name:
 * `component/<Name>/source`, and the `/source` form of its entry id, as `/full` sections are named.
 */
function copySections(knowledge: SolidCatalogKnowledge): ReadonlyMap<string, string> {
  return new Map(
    Object.keys(COMPOSITE_COPIES).flatMap((name): [string, string][] => {
      const entry = knowledge.runtime.components.find((row) => row.exportName === name);
      return [
        [`component/${name}/source`, name],
        ...(entry === undefined
          ? []
          : [[`${entry.guidanceEntry}/source`, name] as [string, string]]),
      ];
    }),
  );
}

export class SolidCatalogKnowledgeError extends Error {
  readonly reason: SolidCatalogProjectionFailureReason;
  readonly repair: Readonly<SolidCatalogProjectionFailure>;

  constructor(failure: SolidCatalogProjectionFailure, message: string) {
    super(`solid-catalog-knowledge: ${message}`);
    this.name = "SolidCatalogKnowledgeError";
    this.reason = failure.reason;
    this.repair = Object.freeze({ ...failure });
  }
}

function refuse(failure: SolidCatalogProjectionFailure, message: string): never {
  throw new SolidCatalogKnowledgeError(failure, message);
}

function canonicalId(value: unknown): string {
  return hashCanonicalId("b3:", new TextEncoder().encode(JSON.stringify(value)));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (!isObject(value) && !Array.isArray(value)) return value;
  if (Object.isFrozen(value)) return value;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return Object.freeze(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra !== undefined) {
    refuse(
      { reason: "invalid-policy", path: `${path}.${extra}` },
      `unknown policy field: ${path}.${extra}`,
    );
  }
}

function stringArray(value: unknown, path: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    refuse({ reason: "invalid-policy", path }, `${path} must be a string array`);
  }
  return Object.freeze([...new Set(value)].sort());
}

function assertPolicy(
  policy: unknown,
  knowledge: SolidCatalogKnowledge,
): SolidCatalogServingPolicy {
  if (!isObject(policy)) {
    refuse({ reason: "invalid-policy", path: "policy" }, "policy is required");
  }
  exactKeys(policy, ["prompt", "retrieval", "capabilities"], "policy");
  const capabilities = stringArray(policy.capabilities, "policy.capabilities");
  if (capabilities === undefined) {
    refuse(
      { reason: "invalid-policy", path: "policy.capabilities" },
      "policy.capabilities is required",
    );
  }
  for (const capability of capabilities) {
    if (!CATALOG_CAPABILITIES.includes(capability as CatalogCapability)) {
      refuse(
        {
          reason: "invalid-policy",
          path: "policy.capabilities",
          requested: capability,
          available: CATALOG_CAPABILITIES,
        },
        `unknown capability: ${capability}`,
      );
    }
  }
  if (!isObject(policy.prompt) || typeof policy.prompt.mode !== "string") {
    refuse({ reason: "invalid-policy", path: "policy.prompt" }, "policy.prompt is required");
  }
  if (!isObject(policy.retrieval) || typeof policy.retrieval.enabled !== "boolean") {
    refuse(
      { reason: "invalid-policy", path: "policy.retrieval.enabled" },
      "policy.retrieval.enabled must be a boolean",
    );
  }
  exactKeys(policy.retrieval, ["enabled"], "policy.retrieval");
  const mode = policy.prompt.mode;
  if (mode !== "full" && mode !== "abridged" && mode !== "omitted") {
    refuse(
      { reason: "invalid-policy", path: "policy.prompt.mode", requested: mode },
      `unknown prompt mode: ${mode}`,
    );
  }
  const entryIds = new Set(knowledge.entries.map((entry) => entry.id));
  if (mode === "abridged") {
    exactKeys(policy.prompt, ["mode", "includeEntries", "includeKinds"], "policy.prompt");
    const includeEntries = stringArray(
      policy.prompt.includeEntries,
      "policy.prompt.includeEntries",
    );
    const includeKinds = stringArray(policy.prompt.includeKinds, "policy.prompt.includeKinds");
    for (const id of includeEntries ?? []) {
      if (!entryIds.has(id)) {
        refuse(
          {
            reason: "unknown-entry",
            path: "policy.prompt.includeEntries",
            requested: id,
            available: Object.freeze([...entryIds].sort()),
          },
          `unknown configured entry: ${id}`,
        );
      }
    }
    for (const kind of includeKinds ?? []) {
      if (!ENTRY_KINDS.has(kind)) {
        refuse(
          {
            reason: "unknown-kind",
            path: "policy.prompt.includeKinds",
            requested: kind,
            available: Object.freeze([...ENTRY_KINDS].sort()),
          },
          `unknown configured kind: ${kind}`,
        );
      }
    }
    return deepFreeze({
      prompt: {
        mode: "abridged",
        ...(includeEntries === undefined ? {} : { includeEntries }),
        ...(includeKinds === undefined ? {} : { includeKinds }),
      },
      retrieval: { enabled: policy.retrieval.enabled },
      capabilities: capabilities as readonly CatalogCapability[],
    });
  }
  exactKeys(policy.prompt, ["mode"], "policy.prompt");
  return deepFreeze({
    prompt: { mode },
    retrieval: { enabled: policy.retrieval.enabled },
    capabilities: capabilities as readonly CatalogCapability[],
  });
}

function declarationText(
  knowledge: SolidCatalogKnowledge,
  ids: readonly string[],
  seen: Set<string>,
): string {
  const byId = new Map(knowledge.api.declarations.map((row) => [row.id, row]));
  const lines: string[] = [];
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    const row = byId.get(id);
    if (row === undefined) {
      refuse({ reason: "invalid-knowledge", requested: id }, `unresolved declaration: ${id}`);
    }
    seen.add(id);
    for (const dep of row.dependencies) visit(dep);
    lines.push(row.text);
  };
  for (const id of ids) visit(id);
  return lines.join("\n\n");
}

function exportDeclarations(
  knowledge: SolidCatalogKnowledge,
  exportName: string,
  seen: Set<string>,
): string {
  const row = knowledge.api.exports.find((entry) => entry.exportName === exportName);
  if (row === undefined) {
    refuse(
      { reason: "invalid-knowledge", requested: exportName },
      `missing export declarations: ${exportName}`,
    );
  }
  return declarationText(knowledge, row.declarationIds, seen);
}

function renderExamples(examples: readonly string[], seen: Set<string>): string {
  const blocks: string[] = [];
  for (const example of examples) {
    if (seen.has(example)) continue;
    seen.add(example);
    blocks.push(`\`\`\`tsx\n${example.trimEnd()}\n\`\`\``);
  }
  return blocks.length === 0 ? "" : `\n\n### examples\n${blocks.join("\n\n")}`;
}

function entryOverview(entry: SolidCatalogEntry, seenExamples = new Set<string>()): string {
  const related =
    entry.relatedEntries.length > 0 ? `\nrelated: ${entry.relatedEntries.join(", ")}` : "";
  const exports =
    entry.apiExports && entry.apiExports.length > 0
      ? `\nexports: ${entry.apiExports.join(", ")}`
      : "";
  return `## ${entry.id}\n${entry.title} — ${entry.description}\n${entry.guidance}${exports}${related}${renderExamples(entry.examples, seenExamples)}`;
}

function familyCard(
  knowledge: SolidCatalogKnowledge,
  entry: SolidCatalogEntry,
  seenExamples = new Set<string>(),
): string {
  const members = knowledge.runtime.components
    .filter((row) => row.family?.entry === entry.id)
    .map((row) => {
      const role = row.family?.role ?? "part";
      const ancestors = row.family?.ancestors?.length
        ? ` ancestors=${row.family.ancestors.join("|")}`
        : "";
      return `- ${row.exportName} (${role}${ancestors}) [${row.guidanceEntry}]`;
    });
  const relatedExamples = entry.relatedEntries
    .map((id) =>
      knowledge.entries.find((candidate) => candidate.id === id && candidate.kind === "example"),
    )
    .filter((candidate): candidate is SolidCatalogEntry => candidate !== undefined)
    .flatMap((candidate) => candidate.examples);
  return `${entryOverview(entry, seenExamples)}\n\n### members\n${members.join("\n")}${renderExamples(relatedExamples, seenExamples)}`;
}

function quotePropName(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(name) ? name : JSON.stringify(name);
}

function renderFocusedProps(entryId: string, props: readonly SolidCatalogProp[]): string {
  const intro = `\n\n### props\nFocused prop summary; retrieve \`${entryId}/full\` for complete declarations and referenced types.`;
  if (props.length === 0) return `${intro}\nNo component-specific props.`;
  const fields = props.map(
    (row) => `${quotePropName(row.name)}${row.optional ? "?" : ""}: ${row.type};`,
  );
  return `${intro}\n\`\`\`ts\n${fields.join("\n")}\n\`\`\``;
}

function componentApi(
  knowledge: SolidCatalogKnowledge,
  entry: SolidCatalogEntry,
  seen: Set<string>,
  seenExamples = new Set<string>(),
): string {
  const exportName = entry.apiExports?.[0];
  const api = exportName
    ? `\n\n### api\n\`\`\`ts\n${exportDeclarations(knowledge, exportName, seen)}\n\`\`\``
    : "";
  return `${entryOverview(entry, seenExamples)}${api}`;
}

function componentSummary(
  knowledge: SolidCatalogKnowledge,
  entry: SolidCatalogEntry,
  seenExamples = new Set<string>(),
): string {
  const exportName = entry.apiExports?.[0];
  const props = knowledge.api.exports.find((row) => row.exportName === exportName)?.props;
  if (entry.apiExports?.length !== 1 || props === undefined) {
    refuse(
      { reason: "invalid-knowledge", requested: entry.id },
      `missing component prop summary: ${entry.id}`,
    );
  }
  return `${entryOverview(entry, seenExamples)}${renderFocusedProps(entry.id, props)}`;
}

function catalogIndex(knowledge: SolidCatalogKnowledge): string {
  const lines = knowledge.entries.map(
    (entry) => `- ${entry.id} [${entry.kind}] ${entry.title} — ${entry.description}`,
  );
  return `# karst/catalog\n${lines.join("\n")}`;
}

const DIRECTORY_PLACEMENTS = catalogDirectoryPlacements(catalogEntries);

function compareEntryIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function directoryEligibleEntries(knowledge: SolidCatalogKnowledge): readonly SolidCatalogEntry[] {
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

function directoryRow(entry: SolidCatalogEntry): string {
  const utility = PUBLIC_UTILITY_EXPORTS.find((row) => row.exportName === entry.title);
  const note =
    DIRECTORY_PLACEMENTS[entry.id]?.directoryNote ??
    (utility !== undefined && "directoryNote" in utility ? utility.directoryNote : undefined);
  // Export names already resolve exactly through get_guidance. Families need
  // their explicit selector because a family title can also name a component.
  return `- ${entry.title}${entry.kind === "family" ? ` [${entry.id}]` : ""}${note === undefined ? "" : ` — ${note}`}`;
}

function catalogDirectory(knowledge: SolidCatalogKnowledge): string {
  const eligible = directoryEligibleEntries(knowledge);
  const used = new Set<string>();
  const sections: string[] = [];
  for (const section of CATALOG_DIRECTORY_SECTIONS) {
    const rows = eligible
      .filter(
        (entry) => entry.kind !== "utility" && DIRECTORY_PLACEMENTS[entry.id]?.section === section,
      )
      .sort((left, right) => {
        const order =
          (DIRECTORY_PLACEMENTS[left.id]?.directoryOrder ?? Number.MAX_SAFE_INTEGER) -
          (DIRECTORY_PLACEMENTS[right.id]?.directoryOrder ?? Number.MAX_SAFE_INTEGER);
        return order || compareEntryIds(left.id, right.id);
      });
    for (const row of rows) used.add(row.id);
    if (rows.length > 0) sections.push(`## ${section}\n${rows.map(directoryRow).join("\n")}`);
  }
  const more = eligible
    .filter((entry) => entry.kind !== "utility" && !used.has(entry.id))
    .sort((left, right) => compareEntryIds(left.id, right.id));
  if (more.length > 0) {
    sections.push(`## More\n${more.map(directoryRow).join("\n")}`);
  }
  const utilities = eligible
    .filter((entry) => entry.kind === "utility")
    .sort((left, right) => compareEntryIds(left.id, right.id));
  if (utilities.length > 0) {
    sections.push(`## Utilities\n${utilities.map(directoryRow).join("\n")}`);
  }
  return sections.length === 0
    ? "# karst/catalog"
    : `# karst/catalog\nRetrieve guidance by export name or bracketed family id; a family is several parts: read it before use.\nIcons: import any Lucide icon by PascalCase name from "@lucide/solid"; no dependency_add.\n${sections.join("\n\n")}`;
}

function renderPrompt(knowledge: SolidCatalogKnowledge, policy: SolidCatalogServingPolicy): string {
  if (policy.prompt.mode === "omitted") return "";
  if (policy.prompt.mode === "full") {
    const seen = new Set<string>();
    const seenExamples = new Set<string>();
    const overviews = knowledge.entries.map((entry) =>
      entry.kind === "family"
        ? familyCard(knowledge, entry, seenExamples)
        : entryOverview(entry, seenExamples),
    );
    const api = knowledge.api.exports
      .map((row) => exportDeclarations(knowledge, row.exportName, seen))
      .filter((text) => text.length > 0);
    return `${overviews.join("\n\n")}\n\n# api\n\`\`\`ts\n${api.join("\n\n")}\n\`\`\`\n`;
  }
  const includeEntries = new Set(policy.prompt.includeEntries ?? []);
  const includeKinds = new Set(policy.prompt.includeKinds ?? []);
  const seen = new Set<string>();
  const seenExamples = new Set<string>();
  const expanded = knowledge.entries
    .filter((entry) => includeEntries.has(entry.id) || includeKinds.has(entry.kind))
    .map((entry) => {
      if (entry.kind === "family") return familyCard(knowledge, entry, seenExamples);
      if (entry.kind === "component") return componentSummary(knowledge, entry, seenExamples);
      if (entry.kind === "utility") return componentApi(knowledge, entry, seen, seenExamples);
      return entryOverview(entry, seenExamples);
    });
  const directory = catalogDirectory(knowledge);
  if (expanded.length === 0) return `${directory}\n`;
  return `${expanded.join("\n\n")}\n\n${directory}\n`;
}

function sectionText(knowledge: SolidCatalogKnowledge, section: string): string | undefined {
  const entry = knowledge.entries.find((row) => row.id === section);
  if (entry) {
    if (entry.kind === "family") return familyCard(knowledge, entry);
    if (entry.kind === "component") return componentSummary(knowledge, entry);
    if (entry.kind === "utility") return componentApi(knowledge, entry, new Set());
    return entryOverview(entry);
  }
  const copy = copySections(knowledge).get(section);
  if (copy !== undefined) return COMPOSITE_COPIES[copy];
  if (section.endsWith("/full")) {
    const base = section.slice(0, -"/full".length);
    const root = knowledge.entries.find((row) => row.id === base);
    if (!root) return undefined;
    if (root.kind === "component" || root.kind === "utility") {
      return componentApi(knowledge, root, new Set());
    }
    const seen = new Set<string>();
    const seenExamples = new Set<string>();
    const visited = new Set<string>();
    const pending = [root.id];
    const expanded: string[] = [];
    while (pending.length > 0) {
      const id = pending.shift()!;
      if (visited.has(id)) continue;
      const entry = knowledge.entries.find((row) => row.id === id);
      if (entry === undefined) {
        refuse({ reason: "invalid-knowledge", requested: id }, `unresolved related entry: ${id}`);
      }
      visited.add(id);
      expanded.push(
        entry.kind === "family"
          ? familyCard(knowledge, entry, seenExamples)
          : entry.kind === "component" || entry.kind === "utility"
            ? componentApi(knowledge, entry, seen, seenExamples)
            : entryOverview(entry, seenExamples),
      );
      for (const related of entry.relatedEntries) {
        if (!visited.has(related)) pending.push(related);
      }
    }
    return expanded.join("\n\n");
  }
  return undefined;
}

function resolveSection(
  knowledge: SolidCatalogKnowledge,
  section: string | undefined,
): CatalogGuidanceResult {
  if (section === undefined || section === "") {
    return { ok: true, section: "", text: catalogIndex(knowledge) };
  }
  const exact = sectionText(knowledge, section);
  if (exact !== undefined) return { ok: true, section, text: exact };
  const exportHits = [
    ...knowledge.runtime.components.map((row) => ({
      name: row.exportName,
      entry: row.guidanceEntry,
    })),
    ...knowledge.runtime.utilities.map((row) => ({
      name: row.exportName,
      entry: row.guidanceEntry,
    })),
  ].filter((row) => row.name === section);
  if (exportHits.length === 1) {
    const text = sectionText(knowledge, exportHits[0]!.entry);
    if (text === undefined) {
      return {
        ok: false,
        reason: "unknown",
        section,
        available: knowledge.entries.map((entry) => entry.id),
      };
    }
    return { ok: true, section: exportHits[0]!.entry, text };
  }
  if (exportHits.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      section,
      candidates: exportHits.map((hit) => hit.entry),
    };
  }
  const idHits = knowledge.entries.filter(
    (row) => row.id === section || row.id.endsWith(`/${section}`) || row.title === section,
  );
  if (idHits.length > 1) {
    return { ok: false, reason: "ambiguous", section, candidates: idHits.map((hit) => hit.id) };
  }
  return {
    ok: false,
    reason: "unknown",
    section,
    available: knowledge.entries.map((entry) => entry.id),
  };
}

function snapshotKnowledge(canonical: SolidCatalogKnowledge): SolidCatalogKnowledge {
  // The generated knowledge is frozen in place, as it is also exported as
  // `solidCatalogCanonicalKnowledge`; supplied knowledge is copied first.
  const snapshot = deepFreeze(
    canonical === generatedKnowledge ? canonical : structuredClone(canonical),
  );
  if (snapshot.schema !== "solid-catalog-knowledge-v1") {
    refuse(
      { reason: "invalid-knowledge", path: "schema" },
      `unknown knowledge schema: ${String(snapshot.schema)}`,
    );
  }
  // The generated knowledge's id is checked when it is generated and by the catalog tests; every
  // process loads it, so only supplied knowledge is re-hashed here.
  if (canonical === generatedKnowledge) return snapshot;
  const expectedId = canonicalId({
    domain: KNOWLEDGE_DOMAIN,
    schema: snapshot.schema,
    packageSpecifier: snapshot.packageSpecifier,
    api: snapshot.api,
    runtime: snapshot.runtime,
    entries: snapshot.entries,
  });
  if (snapshot.id !== expectedId) {
    refuse(
      { reason: "invalid-knowledge", path: "id", requested: snapshot.id },
      `knowledge id mismatch: expected ${expectedId}, received ${snapshot.id}`,
    );
  }
  return snapshot;
}

/**
 * The knowledge a policy serves: entries requiring a capability the policy does not hold are
 * withheld, with their runtime component rows and every relation to them. Membership is not
 * filtered; it is the gate's, and posture changes only what is taught.
 */
function servedKnowledge(
  knowledge: SolidCatalogKnowledge,
  capabilities: readonly CatalogCapability[],
): SolidCatalogKnowledge {
  const withheld = new Set(
    knowledge.entries
      .filter((entry) => entry.requires !== undefined && !capabilities.includes(entry.requires))
      .map((entry) => entry.id),
  );
  if (withheld.size === 0) return knowledge;
  return deepFreeze({
    ...knowledge,
    runtime: {
      ...knowledge.runtime,
      components: knowledge.runtime.components.filter((row) => !withheld.has(row.guidanceEntry)),
    },
    entries: knowledge.entries
      .filter((entry) => !withheld.has(entry.id))
      .map((entry) =>
        entry.relatedEntries.some((id) => withheld.has(id))
          ? { ...entry, relatedEntries: entry.relatedEntries.filter((id) => !withheld.has(id)) }
          : entry,
      ),
  });
}

export function createSolidCatalogKnowledgeModule(
  canonical: SolidCatalogKnowledge = generatedKnowledge,
  frameLimitBytes = CATALOG_MCP_FRAME_MAX_BYTES,
): SolidCatalogKnowledgeModule {
  const snapshot = snapshotKnowledge(canonical);
  const components = Object.freeze(snapshot.runtime.components.map((row) => row.exportName));
  const utilities = Object.freeze(snapshot.runtime.utilities.map((row) => row.exportName));
  const overlap = components.find((name) => utilities.includes(name));
  if (overlap !== undefined) {
    refuse(
      { reason: "invalid-knowledge", requested: overlap },
      `runtime export classified twice: ${overlap}`,
    );
  }
  const runtimeMembership = Object.freeze({ components, utilities });
  return Object.freeze({
    knowledgeId: snapshot.id,
    runtimeMembership,
    project(policy: SolidCatalogServingPolicy) {
      const checked = assertPolicy(policy, snapshot);
      const served = servedKnowledge(snapshot, checked.capabilities);
      const promptText = renderPrompt(served, checked);
      const bytes = new TextEncoder().encode(promptText).byteLength;
      const limit =
        checked.prompt.mode === "omitted"
          ? PROMPT_BYTE_CEILINGS.omitted
          : Math.min(PROMPT_BYTE_CEILINGS[checked.prompt.mode], frameLimitBytes);
      if (bytes > limit) {
        refuse(
          { reason: "prompt-overflow", actualBytes: bytes, limitBytes: limit },
          `prompt overflow: ${bytes} bytes exceeds ${limit}`,
        );
      }
      const id = canonicalId({
        domain: PROJECTION_DOMAIN,
        knowledgeId: snapshot.id,
        policy: checked,
        promptText,
        copies: COMPOSITE_COPIES,
      });
      return Object.freeze({
        id,
        knowledgeId: snapshot.id,
        served,
        promptText,
        copySections: Object.freeze([...copySections(served).keys()]),
        guidance(section) {
          if (!checked.retrieval.enabled) {
            return { ok: false, reason: "disabled", section: section ?? "" };
          }
          const result = resolveSection(served, section);
          if (result.ok) {
            const actualBytes = new TextEncoder().encode(result.text).byteLength;
            if (actualBytes > frameLimitBytes) {
              refuse(
                {
                  reason: "guidance-overflow",
                  requested: result.section,
                  actualBytes,
                  limitBytes: frameLimitBytes,
                },
                `guidance overflow: ${actualBytes} bytes exceeds ${frameLimitBytes}`,
              );
            }
          }
          return result;
        },
      } satisfies SolidCatalogProjection);
    },
  });
}

export interface SolidCatalogSizeMeasurements {
  readonly fullPromptBytes: number;
  readonly abridgedPromptBytes: number;
  readonly omittedPromptBytes: number;
  readonly indexBytes: number;
  readonly largestDetail: { readonly section: string; readonly bytes: number };
}

export function measureSolidCatalogKnowledge(
  canonical: SolidCatalogKnowledge,
  frameLimitBytes = CATALOG_MCP_FRAME_MAX_BYTES,
): SolidCatalogSizeMeasurements {
  const module = createSolidCatalogKnowledgeModule(canonical);
  const size = (text: string): number => new TextEncoder().encode(text).byteLength;
  const retrieval = { enabled: true };
  const capabilities = CATALOG_CAPABILITIES;
  const full = module.project({ prompt: { mode: "full" }, retrieval, capabilities });
  const abridged = module.project({ prompt: { mode: "abridged" }, retrieval, capabilities });
  const omitted = module.project({ prompt: { mode: "omitted" }, retrieval, capabilities });
  const sections = [
    "",
    ...canonical.entries.map((entry) => entry.id),
    ...canonical.entries.map((entry) => `${entry.id}/full`),
    ...copySections(canonical).keys(),
  ];
  let largestDetail: { readonly section: string; readonly bytes: number } = Object.freeze({
    section: "",
    bytes: 0,
  });
  for (const section of sections) {
    const result = omitted.guidance(section);
    if (!result.ok) {
      refuse(
        { reason: "invalid-knowledge", requested: section },
        `generated guidance section does not resolve: ${section}`,
      );
    }
    const measured = size(result.text);
    if (measured > largestDetail.bytes) {
      largestDetail = Object.freeze({ section, bytes: measured });
    }
  }
  const measurements = Object.freeze({
    fullPromptBytes: size(full.promptText),
    abridgedPromptBytes: size(abridged.promptText),
    omittedPromptBytes: size(omitted.promptText),
    indexBytes: size(catalogIndex(canonical)),
    largestDetail,
  });
  const largestPrompt = Math.max(measurements.fullPromptBytes, measurements.abridgedPromptBytes);
  if (largestPrompt > frameLimitBytes) {
    refuse(
      { reason: "prompt-overflow", actualBytes: largestPrompt, limitBytes: frameLimitBytes },
      `measured prompt overflow: ${largestPrompt} bytes exceeds ${frameLimitBytes}`,
    );
  }
  if (measurements.largestDetail.bytes > frameLimitBytes) {
    refuse(
      {
        reason: "guidance-overflow",
        requested: measurements.largestDetail.section,
        actualBytes: measurements.largestDetail.bytes,
        limitBytes: frameLimitBytes,
      },
      `measured guidance overflow: ${measurements.largestDetail.bytes} bytes exceeds ${frameLimitBytes}`,
    );
  }
  return measurements;
}

export const solidCatalogKnowledge = createSolidCatalogKnowledgeModule();
export { generatedKnowledge as solidCatalogCanonicalKnowledge, PROMPT_BYTE_CEILINGS };
export { solidCatalogUsageFragments } from "./guidance-examples";
export type { CatalogCapability, CatalogGuidanceResult, SolidCatalogProjection } from "./types";
