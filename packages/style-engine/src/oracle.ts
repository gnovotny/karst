import postcss, { type ChildNode } from "postcss";

export const TAILWIND_VITE_ORACLE_ROOT = "tools/tailwind-vite-oracle";

type OraclePolicyDisposition = "refusal" | "ratified-policy" | "ratified-host-policy";

export interface ExpectedRefusal {
  readonly id: string;
  readonly reason: string;
  readonly owningTask: `task-${1 | 2 | 3 | 4 | 5 | 6 | 7}`;
  readonly viteBehavior: string;
  readonly karstBehavior: string;
  readonly disposition: OraclePolicyDisposition;
  readonly diagnostic: string;
  readonly repair: string;
}

export interface OracleComparisonInput {
  readonly fixtureId: string;
  readonly kind: "css" | "refusal" | "candidates" | "policy";
  readonly karst: string;
  readonly vite: string;
}

export interface OracleComparisonOk {
  readonly ok: true;
  readonly rosterEntry?: ExpectedRefusal;
}

export function expectedRefusalRoster(): readonly ExpectedRefusal[] {
  return [
    {
      id: "policy.config-directive",
      reason: "Karst refuses @config; Vite may load a JS config module",
      owningTask: "task-2",
      viteBehavior: "loads JS config",
      karstBehavior: "refuse before module resolution",
      disposition: "refusal",
      diagnostic: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
      repair: "replace-config-with-native-css",
    },
    {
      id: "policy.plugin-directive",
      reason: "Karst refuses @plugin; Vite may load a JS plugin module",
      owningTask: "task-2",
      viteBehavior: "loads JS plugin",
      karstBehavior: "refuse before module resolution",
      disposition: "refusal",
      diagnostic: "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
      repair: "replace-plugin-with-native-css",
    },
    {
      id: "policy.external-url",
      reason: "Karst refuses HTTP(S), protocol-relative, file:, and blob: URLs",
      owningTask: "task-2",
      viteBehavior: "may emit a live URL",
      karstBehavior: "refuse with repair to a relative StyleDependencySource",
      disposition: "refusal",
      diagnostic: "KST_STYLE_REMOTE_IMPORT",
      repair: "remove-remote-style-import",
    },
    {
      id: "policy.root-absolute-url",
      reason: "No public-directory contract; root-absolute project URLs are refused",
      owningTask: "task-2",
      viteBehavior: "resolves from Vite public root",
      karstBehavior: "refuse; repair is a relative dependency",
      disposition: "refusal",
      diagnostic: "KST_STYLE_ROOT_ABSOLUTE_URL",
      repair: "use-relative-asset-url",
    },
    {
      id: "policy.data-url",
      reason: "V1 refuses every data URL",
      owningTask: "task-4",
      viteBehavior: "may keep data URLs",
      karstBehavior: "refuse; repair is a content-addressed style dependency",
      disposition: "refusal",
      diagnostic: "KST_STYLE_DATA_URL",
      repair: "replace-data-url-with-dependency",
    },
    {
      id: "policy.local-font",
      reason: "V1 refuses local(...) font sources",
      owningTask: "task-4",
      viteBehavior: "may keep local() in font-face",
      karstBehavior: "refuse; repair is a relative content-addressed font",
      disposition: "refusal",
      diagnostic: "KST_STYLE_LOCAL_FONT",
      repair: "replace-local-font-with-dependency",
    },
    {
      id: "policy.envelope-glob-vs-vite-fs",
      reason: "Globs enumerate only frozen logical paths; Vite enumerates the host filesystem",
      owningTask: "task-1",
      viteBehavior: "directory walk from cwd / project root",
      karstBehavior: "missing logical path refuses; workspace observation is not compile authority",
      disposition: "refusal",
      diagnostic: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
      repair: "author-style-dependency",
    },
    {
      id: "policy.nf-print-vs-raw-comments",
      reason:
        "Project scanner input is canonical NF print, not raw bytes, so comments and formatting are not candidates",
      owningTask: "task-3",
      viteBehavior: "scans the file on disk, including comments",
      karstBehavior: "scans NF print of admitted modules",
      disposition: "ratified-policy",
      diagnostic: "none",
      repair: "none",
    },
    {
      id: "policy.shadowroot-document-selectors",
      reason: "body/html/:root inside the current ShadowRoot is not document-root Vite behavior",
      owningTask: "task-7",
      viteBehavior: "document-root cascade",
      karstBehavior: "selectors apply inside the project ShadowRoot; no rewrite",
      disposition: "ratified-host-policy",
      diagnostic: "none",
      repair: "none",
    },
    {
      id: "policy.no-public-root",
      reason: "This stage has no public/ directory contract",
      owningTask: "task-4",
      viteBehavior: "serves /public files",
      karstBehavior: "root-absolute URLs refuse",
      disposition: "refusal",
      diagnostic: "KST_STYLE_ASSET_URL_ESCAPE",
      repair: "use-relative-asset-url",
    },
  ];
}

function canonicalNode(node: ChildNode): unknown {
  if (node.type === "decl") {
    return ["declaration", node.prop, node.value, node.important];
  }
  if (node.type === "rule") {
    return ["rule", node.selector, (node.nodes ?? []).map(canonicalNode)];
  }
  if (node.type === "atrule") {
    return ["at-rule", node.name, node.params, (node.nodes ?? []).map(canonicalNode)];
  }
  return [node.type];
}

export function normalizeSemanticCss(css: string): string {
  const stripped = css
    .replace(/\/\*# sourceMappingURL=[\s\S]*?\*\//g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  return JSON.stringify(
    postcss
      .parse(stripped, { from: undefined })
      .nodes.filter((node) => node.type !== "comment")
      .map(canonicalNode),
  );
}

function collectRuleSelectors(nodes: unknown[], out: string[]): void {
  for (const node of nodes) {
    if (!Array.isArray(node)) continue;
    if (node[0] === "rule") {
      out.push(String(node[1]));
      collectRuleSelectors((node[2] as unknown[]) ?? [], out);
    } else if (node[0] === "at-rule") {
      collectRuleSelectors((node[3] as unknown[]) ?? [], out);
    }
  }
}

export function semanticRuleSelectors(css: string): readonly string[] {
  const out: string[] = [];
  collectRuleSelectors(JSON.parse(normalizeSemanticCss(css)) as unknown[], out);
  return out;
}

export function semanticCssDeltaSelectors(baseline: string, actual: string): readonly string[] {
  const base = new Set(semanticRuleSelectors(baseline));
  return semanticRuleSelectors(actual).filter((selector) => !base.has(selector));
}

export function semanticCssHasDeclaration(
  css: string,
  selector: string,
  property: string,
  value?: string,
): boolean {
  let found = false;
  postcss.parse(css, { from: undefined }).walkRules((rule) => {
    if (found || !rule.selectors.includes(selector)) return;
    found = (rule.nodes ?? []).some(
      (node) =>
        node.type === "decl" &&
        node.prop === property &&
        (value === undefined || node.value === value),
    );
  });
  return found;
}

function unclassified(input: OracleComparisonInput): never {
  throw new Error(
    `unclassified oracle difference: ${input.fixtureId} (${input.kind}) karst=${JSON.stringify(input.karst)} vite=${JSON.stringify(input.vite)}`,
  );
}

export function classifyOracleDifference(input: OracleComparisonInput): OracleComparisonOk {
  if (input.kind === "css") {
    if (normalizeSemanticCss(input.karst) === normalizeSemanticCss(input.vite)) return { ok: true };
    unclassified(input);
  }
  if (input.kind === "candidates") {
    if (input.karst === input.vite) return { ok: true };
    unclassified(input);
  }

  const rosterEntry = expectedRefusalRoster().find((row) => row.id === input.fixtureId);
  if (rosterEntry === undefined) unclassified(input);

  const viteAccepted = input.vite === "accepted" || input.vite === "emitted";
  if (input.kind === "refusal" || rosterEntry.disposition === "refusal") {
    if (rosterEntry.disposition !== "refusal") {
      throw new Error(
        `unclassified oracle difference: ${input.fixtureId} is ${rosterEntry.disposition}, not a refusal`,
      );
    }
    if (input.karst !== rosterEntry.diagnostic) {
      throw new Error(
        `missing Karst disposition: ${input.fixtureId} expected ${rosterEntry.diagnostic}+${rosterEntry.repair}, got ${input.karst}`,
      );
    }
    if (rosterEntry.diagnostic === "none" || rosterEntry.repair === "none") {
      throw new Error(`missing Karst disposition: ${input.fixtureId} refusal has none`);
    }
    if (!viteAccepted) {
      throw new Error(`unexpected Vite result: ${input.fixtureId} vite=${input.vite}`);
    }
    return { ok: true, rosterEntry };
  }

  if (
    rosterEntry.disposition !== "ratified-policy" &&
    rosterEntry.disposition !== "ratified-host-policy"
  ) {
    unclassified(input);
  }
  if (rosterEntry.diagnostic !== "none" || rosterEntry.repair !== "none") {
    throw new Error(`missing Karst disposition: ${input.fixtureId} ratified row must be none/none`);
  }
  if (input.karst !== "none") {
    throw new Error(
      `missing Karst disposition: ${input.fixtureId} expected none, got ${input.karst}`,
    );
  }
  if (!viteAccepted) {
    throw new Error(`unexpected Vite result: ${input.fixtureId} vite=${input.vite}`);
  }
  return { ok: true, rosterEntry };
}
