import { REGISTRY } from "../../../authoring-surface/src/registry/diagnostics";
import { expectedRefusalRoster } from "../../src/oracle";
import { CSS_ENTRY_RESERVED_DIAGNOSTICS } from "./diagnostics";

function registeredRepairForCode(code: string): string | undefined {
  return REGISTRY[code]?.repairId ?? undefined;
}

const CSS_ENTRY_MATRIX_FAMILIES = [
  "Ordinary CSS",
  "Tailwind CSS-first",
  "Optimizer",
  "Resolution",
  "Dependency authoring",
  "Canonical scanner corpus",
  "Candidate discovery",
  "Source sets",
  "Config/plugins",
  "Catalog",
  "Final CSS safety",
  "Evidence",
  "Assets",
  "Authored identity",
  "Compile/artifact identity",
  "Exactness",
  "Delivery",
  "Eject",
  "Diagnostics",
  "Product",
] as const;

type CssEntryMatrixFamily = (typeof CSS_ENTRY_MATRIX_FAMILIES)[number];
type CssEntryOwningTask = `task-${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}`;
type CssEntryClassification = `${CssEntryOwningTask}-executable`;

interface AcceptanceCase {
  readonly id: string;
  readonly family: CssEntryMatrixFamily;
  readonly fixture: string;
  readonly owningTask: CssEntryOwningTask;
  readonly classification: CssEntryClassification;
  readonly expectedNormalizedCssOrTrace: string;
  readonly closureDelta: string;
  readonly identityDelta: string;
  readonly diagnostic: string;
  readonly repair: string;
}

function executable(
  family: CssEntryMatrixFamily,
  id: string,
  task: AcceptanceCase["owningTask"],
  fixture: string,
  expected: string,
  closure: string,
  identity: string,
  diagnostic: string,
  repair: string,
): AcceptanceCase {
  return {
    id,
    family,
    fixture,
    owningTask: task,
    classification: `${task}-executable`,
    expectedNormalizedCssOrTrace: expected,
    closureDelta: closure,
    identityDelta: identity,
    diagnostic,
    repair,
  };
}

const CSS_ENTRY_ACCEPTANCE_CASES: readonly AcceptanceCase[] = [
  {
    id: "task0.pins.oxide-lightning",
    family: "Optimizer",
    fixture: "packages/style-engine/package.json + pnpm-lock.yaml",
    owningTask: "task-0",
    classification: "task-0-executable",
    expectedNormalizedCssOrTrace:
      "pins @tailwindcss/oxide@4.3.2 and lightningcss@1.32.0; preset Chrome 111 / Firefox 128 / Safari 16.4 / iOS 16.4; two Lightning passes",
    closureDelta: "direct production deps; complete optional native roster lock-gated",
    identityDelta: "selected native binding enters StyleCompileInputId, not StyleArtifactId",
    diagnostic: "KST_CSS_OPTIMIZER_PIN_MISMATCH",
    repair: "report-system-fault",
  },
  {
    id: "task0.oracle.refusals",
    family: "Config/plugins",
    fixture: "tools/tailwind-vite-oracle expected-refusal roster",
    owningTask: "task-0",
    classification: "task-0-executable",
    expectedNormalizedCssOrTrace:
      "unclassified oracle differences throw; @config/@plugin/external/root/data/local classified",
    closureDelta: "oracle lock is out-of-workspace; no vite in production import closure",
    identityDelta: "none",
    diagnostic: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    repair: "replace-config-with-native-css",
  },
  executable(
    "Ordinary CSS",
    "ordinary.card-nesting-layers",
    "task-2",
    "style.css .card + nesting + @layer/@media/@supports/@container/@keyframes/@font-face/@property",
    "vite-oracle:ordinary.card-nesting-layers",
    "root CSS + imported CSS + local assets",
    "StyledProjectId moves with stylesheet NF and dependency graph",
    "none",
    "none",
  ),
  {
    id: "tw.theme-source-utility-variant",
    family: "Tailwind CSS-first",
    fixture:
      "@theme @source @utility @variant @custom-variant @apply @reference alpha/spacing import modifiers prefix/important source(none)",
    owningTask: "task-3",
    classification: "task-3-executable",
    expectedNormalizedCssOrTrace: "vite-oracle:tw.css-first-surface",
    closureDelta: "CSS graph + scanner sources",
    identityDelta: "candidateDiscovery tailwind-scanner; ProjectCandidateSetId moves",
    diagnostic: "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED",
    repair: "select-tailwind-scanner",
  },
  {
    id: "opt.two-pass-preset",
    family: "Optimizer",
    fixture: "pinned Lightning twice + warning filter + media not-all rewrite + minify",
    owningTask: "task-4",
    classification: "task-4-executable",
    expectedNormalizedCssOrTrace: "semantic-normalized CSS matching pinned optimize()",
    closureDelta: "preset pin in StyleCompileInputId",
    identityDelta: "StyleCompileInputId moves on preset/pin; StyleArtifactId moves on emitted CSS",
    diagnostic: "KST_CSS_OPTIMIZER_WARNING",
    repair: "review-optimizer-warning",
  },
  {
    id: "res.relative-package-cycle",
    family: "Resolution",
    fixture:
      "relative, nested-relative, package, catalog, subpath, url(), @reference, missing/cycle/traversal/depth",
    owningTask: "task-2",
    classification: "task-2-executable",
    expectedNormalizedCssOrTrace: "resolved graph or coded refuse",
    closureDelta: "every edge: logical path, hash, importer, kind, trust class",
    identityDelta: "StyleDependencyGraphId moves",
    diagnostic: "KST_STYLE_DEPENDENCY_MISSING",
    repair: "create-style-dependency",
  },
  executable(
    "Dependency authoring",
    "dep.cas-add-replace-remove",
    "task-1",
    "add/replace/remove CSS and assets with CAS; reachable-only; referenced deletion",
    "closure equals reachable admitted records",
    "workspace freeze never compile authority",
    "StyledProjectId + StyleDependencyGraphId",
    "none",
    "none",
  ),
  {
    id: "scan.nf-vs-cooked",
    family: "Canonical scanner corpus",
    fixture: "formatting/comment-only vs cooked-string edit; Oxide vs Vite over same NF print",
    owningTask: "task-3",
    classification: "task-3-executable",
    expectedNormalizedCssOrTrace: "candidate set identity preserved or moved as specified",
    closureDelta: "NF print of modules; exact bytes of @source records",
    identityDelta: "ProjectCandidateSetId",
    diagnostic: "KST_STYLE_FILESYSTEM_SCAN_REACHED",
    repair: "report-system-fault",
  },
  {
    id: "disc.mode-isolation",
    family: "Candidate discovery",
    fixture:
      "scanner-default class/className/classList/lookup/cva/cn; NF-only without Oxide; no fallback; poisoned FS",
    owningTask: "task-3",
    classification: "task-3-executable",
    expectedNormalizedCssOrTrace: "scanner: Tailwind candidates; nf: harvest only",
    closureDelta: "exactly one mode per revision",
    identityDelta: "candidateDiscovery field + ProjectCandidateSetId",
    diagnostic: "KST_STYLE_SCANNER_FAILED",
    repair: "report-system-fault",
  },
  {
    id: "src.include-exclude-safelist",
    family: "Source sets",
    fixture:
      "defaults, source(none), include/exclude union, inline safelist, glob add/delete, root escape",
    owningTask: "task-3",
    classification: "task-3-executable",
    expectedNormalizedCssOrTrace: "match set equals frozen logical paths",
    closureDelta: "source/glob match set in compile input",
    identityDelta: "StyleCompileInputId",
    diagnostic: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
    repair: "author-style-dependency",
  },
  {
    id: "cfg.root-and-imported",
    family: "Config/plugins",
    fixture: "root and imported @config/@plugin",
    owningTask: "task-5",
    classification: "task-5-executable",
    expectedNormalizedCssOrTrace: "refuse before module load; no JS loaded",
    closureDelta: "no JS module bytes in closure",
    identityDelta: "none (refusal)",
    diagnostic: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    repair: "replace-config-with-native-css",
  },
  {
    id: "cat.manifest-both-modes",
    family: "Catalog",
    fixture:
      "package-wide generated stylesheet completeness; component import; unregistered pre-4b fixture",
    owningTask: "task-6",
    classification: "task-6-executable",
    expectedNormalizedCssOrTrace: "full pregenerated catalog CSS iff Solid catalog module imported",
    closureDelta: "CatalogStyleAuthority carries generated stylesheet id and bytes",
    identityDelta: "StyleCompileInputId moves on stylesheet authority",
    diagnostic: "none",
    repair: "none",
  },
  {
    id: "safe.d6-closed-policy",
    family: "Final CSS safety",
    fixture:
      "admit Lightning selectors/at-rules/fragments/rewritten assets; refuse unresolved import, config/plugin, external/root/data/local, executable CSS, missing trust, caps",
    owningTask: "task-4",
    classification: "task-4-executable",
    expectedNormalizedCssOrTrace: "same policy for project/package/catalog bytes",
    closureDelta: "StyleSafetyCertificate binds artifact + policy + trust classes",
    identityDelta: "StyleArtifactId + certificate; evidence does not move it",
    diagnostic: "KST_FINAL_CSS_EXTERNAL_URL",
    repair: "remove-external-ref",
  },
  {
    id: "ev.maps-not-safety",
    family: "Evidence",
    fixture:
      "root/import/package, apply/utility, NF sites, Oxide positions, import chains, catalog, source maps; typed edit needs one proven span",
    owningTask: "task-4",
    classification: "task-4-executable",
    expectedNormalizedCssOrTrace: "StyleEvidenceId sidecar; unavailable mapping degrades",
    closureDelta: "evidence bytes excluded from artifact id",
    identityDelta: "StyleEvidenceId only",
    diagnostic: "none",
    repair: "none",
  },
  {
    id: "asset.nested-url-rewrite",
    family: "Assets",
    fixture:
      "nested imported URL bases, images/fonts, hashes, MIME/size, missing/traversal, fragment/remote/root/data/local; gateway routes",
    owningTask: "task-4",
    classification: "task-4-executable",
    expectedNormalizedCssOrTrace:
      "canonical origin-relative revision-addressed URLs without StyleArtifactId in the path",
    closureDelta: "asset table in artifact",
    identityDelta: "StyleArtifactId moves with bytes/path/MIME/URL policy",
    diagnostic: "KST_STYLE_ASSET_MISSING",
    repair: "add-style-asset",
  },
  executable(
    "Authored identity",
    "id.styled-project-v2",
    "task-1",
    "module NF + root stylesheet NF + dependency graph + mode + candidate set",
    "StyledProjectId moves only on author-controlled CSS inputs",
    "external pins do not move authored id",
    "StyledProjectId",
    "none",
    "none",
  ),
  executable(
    "Compile/artifact identity",
    "id.compile-vs-artifact",
    "task-1",
    "closure/catalog/tool/policy/preset vs CSS/asset/path/URL-policy; native binding in compile id only",
    "portable across workspace paths",
    "selected native in StyleCompileInputId; roster is lock-gate only",
    "StyleCompileInputId / StyleArtifactId",
    "KST_CSS_OPTIMIZER_PIN_MISMATCH",
    "report-system-fault",
  ),
  executable(
    "Exactness",
    "exact.cold-warm-delete",
    "task-7",
    "cold=warm each mode; deletion removes CSS/assets; cache delete rebuilds; snapshot change blocks activation",
    "identical artifact after cache wipe",
    "no ambient files",
    "unchanged ids on rebuild",
    "KST_CSS_OPTIMIZER_PIN_MISMATCH",
    "report-system-fault",
  ),
  executable(
    "Delivery",
    "del.composite-promotion",
    "task-6",
    "all CSS/assets durable before pointer; reconnect/publication/rollback/GC; cursor/time/chunk/lease outside identity",
    "successor promotion record, not AuthorPromotionRecordV1 field adds",
    "gateway exact routes",
    "activation record separate from StyleArtifactId",
    "none",
    "none",
  ),
  {
    id: "eject.roundtrip",
    family: "Eject",
    fixture:
      "root/imported CSS, scanner docs, binary assets, paths, mode, digests; collisions refuse; re-admit identities",
    owningTask: "task-1",
    classification: "task-1-executable",
    expectedNormalizedCssOrTrace: "exact bytes + portable metadata",
    closureDelta: "no package CSS in eject; same external authorities",
    identityDelta: "StyledProjectId, StyleDependencyGraphId, StyleCompileInputId",
    diagnostic: "KST_EJECT_INTEGRITY_FAILED",
    repair: "report-system-fault",
  },
  {
    id: "task0.diag.reserved",
    family: "Diagnostics",
    fixture: "diagnostic registry: the reserved style diagnostics",
    owningTask: "task-0",
    classification: "task-0-executable",
    expectedNormalizedCssOrTrace:
      "every reserved code has future emitter/task owner and typed repair",
    closureDelta: "none",
    identityDelta: "none",
    diagnostic: "the reserved style diagnostics",
    repair: "per-row",
  },
  executable(
    "Diagnostics",
    "diag.emitters-land",
    "task-7",
    "every reserved code reachable or explicitly disposed",
    "no dead served repairs",
    "none",
    "none",
    "KST_STYLE_DEPENDENCY_MISSING",
    "create-style-dependency",
  ),
  executable(
    "Product",
    "prod.journey",
    "task-6",
    "normalize → gate → WAL/publish → promoted composite → exact gateway routes → style channel → constructed sheet",
    "computed styles for local selectors, unregistered catalog fixture, project-overridden tokens",
    "catalog manifest when Solid catalog imported",
    "activation after durable promotion",
    "none",
    "none",
  ),
];

export const CSS_ENTRY_ACCEPTANCE_MANIFEST = Object.freeze({
  families: CSS_ENTRY_MATRIX_FAMILIES,
  cases: CSS_ENTRY_ACCEPTANCE_CASES,
});

export function acceptanceManifestCoverageFailures(
  manifest: typeof CSS_ENTRY_ACCEPTANCE_MANIFEST,
): readonly string[] {
  const failures: string[] = [];
  const named = new Set(manifest.families);
  if (named.size !== 20) failures.push(`expected 20 families, got ${named.size}`);
  for (const family of CSS_ENTRY_MATRIX_FAMILIES) {
    const cases = manifest.cases.filter((row) => row.family === family);
    if (cases.length === 0) failures.push(`family ${family} has no cases`);
    for (const row of cases) {
      if (
        !row.fixture ||
        !row.expectedNormalizedCssOrTrace ||
        !row.closureDelta ||
        !row.identityDelta
      ) {
        failures.push(`${row.id} is missing fixture/css/closure/identity`);
      }
      if (!row.diagnostic) failures.push(`${row.id} is missing diagnostic behavior`);
      if (row.repair === undefined) failures.push(`${row.id} is missing repair`);
      else if (row.diagnostic === "none") {
        if (row.repair !== "none") {
          failures.push(`${row.id} diagnostic none must carry repair none`);
        }
      } else if (/^KST_[A-Z0-9_]+$/.test(row.diagnostic)) {
        const expectedRepair = registeredRepairForCode(row.diagnostic);
        if (expectedRepair === undefined) {
          failures.push(`${row.id} diagnostic ${row.diagnostic} has no registered repair`);
        } else if (row.repair !== expectedRepair) {
          failures.push(
            `${row.id} repair ${row.repair} !== ${expectedRepair} for ${row.diagnostic}`,
          );
        }
      }
      if (row.owningTask === "task-0" && row.classification !== "task-0-executable") {
        failures.push(`${row.id} is Task 0 but not executable`);
      }
      if (row.id === "eject.roundtrip") {
        if (row.classification !== "task-1-executable") {
          failures.push(`${row.id} is Task 1d owned but not executable`);
        }
      } else if (row.id === "res.relative-package-cycle") {
        if (row.classification !== "task-2-executable") {
          failures.push(`${row.id} is Task 2b owned but not executable`);
        }
      } else if (
        row.id === "scan.nf-vs-cooked" ||
        row.id === "src.include-exclude-safelist" ||
        row.id === "disc.mode-isolation" ||
        row.id === "tw.theme-source-utility-variant"
      ) {
        if (row.classification !== "task-3-executable") {
          failures.push(`${row.id} is Task 3 owned but not executable`);
        }
      } else if (
        row.id === "opt.two-pass-preset" ||
        row.id === "safe.d6-closed-policy" ||
        row.id === "asset.nested-url-rewrite" ||
        row.id === "ev.maps-not-safety"
      ) {
        if (row.classification !== "task-4-executable") {
          failures.push(`${row.id} is Task 4 owned but not executable`);
        }
      } else if (row.id === "cfg.root-and-imported") {
        if (row.classification !== "task-5-executable") {
          failures.push(`${row.id} is Task 5 owned but not executable`);
        }
      } else if (row.id === "cat.manifest-both-modes") {
        if (row.classification !== "task-6-executable") {
          failures.push(`${row.id} is Task 6a owned but not executable`);
        }
      } else if (row.classification !== `${row.owningTask}-executable`) {
        failures.push(`${row.id} is not executable for ${row.owningTask}`);
      }
    }
  }
  for (const policy of expectedRefusalRoster()) {
    if (
      policy.disposition !== "refusal" &&
      policy.disposition !== "ratified-policy" &&
      policy.disposition !== "ratified-host-policy"
    ) {
      failures.push(`${policy.id} missing oracle policy disposition`);
      continue;
    }
    if (policy.disposition === "refusal") {
      if (
        !policy.diagnostic ||
        policy.diagnostic === "none" ||
        !policy.repair ||
        policy.repair === "none"
      ) {
        failures.push(`${policy.id} refusal must name exact diagnostic+repair`);
        continue;
      }
      const reserved = CSS_ENTRY_RESERVED_DIAGNOSTICS.find(
        (row) => row.refusalRosterId === policy.id,
      );
      if (reserved === undefined) {
        failures.push(`${policy.id} has no reserved diagnostic`);
      } else {
        if (reserved.code !== policy.diagnostic) {
          failures.push(
            `${policy.id} diagnostic ${policy.diagnostic} !== reserved ${reserved.code}`,
          );
        }
        if (reserved.repair?.id !== policy.repair) {
          failures.push(`${policy.id} repair ${policy.repair} !== reserved ${reserved.repair?.id}`);
        }
        if (reserved.owningTask !== policy.owningTask) {
          failures.push(
            `${policy.id} owningTask ${policy.owningTask} !== reserved ${reserved.owningTask}`,
          );
        }
      }
      continue;
    }
    if (policy.diagnostic !== "none" || policy.repair !== "none") {
      failures.push(`${policy.id} ${policy.disposition} must have diagnostic/repair none`);
    }
    const reserved = CSS_ENTRY_RESERVED_DIAGNOSTICS.find(
      (row) => row.refusalRosterId === policy.id,
    );
    if (reserved !== undefined) {
      failures.push(`${policy.id} ${policy.disposition} must not attach reserved ${reserved.code}`);
    }
    if (policy.disposition === "ratified-host-policy" && policy.owningTask !== "task-7") {
      failures.push(`${policy.id} ratified-host-policy must be owned by task-7`);
    }
  }
  return failures;
}
