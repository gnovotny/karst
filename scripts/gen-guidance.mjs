#!/usr/bin/env node
/**
 * gen-guidance.mjs — assemble the version-matched guidance bundle
 * `packages/authoring-surface/src/guidance.gen.ts` from the topic sources under
 * `packages/authoring-surface/guidance/*`. The topic set is {@link HAND_WRITTEN}.
 *
 * All topics are authored Markdown. Per-code explanations are served from the diagnostic
 * registry `packages/authoring-surface/src/registry/diagnostics.ts` directly.
 * Catalog guidance is not part of this bundle. The project service composes
 * the complete `solidCatalogKnowledge` projection behind `get_guidance`.
 *
 * The hand-authored topics are hand-authored EXCEPT between profile markers:
 * each construct's authored-member list is generated from
 * `packages/authoring-surface/src/registry/profile.ts` into a `<!-- profile:begin … -->` region
 * Coverage is checked both directions — a marker naming no row,
 * and a members-bearing row with no marker, are each red.
 *
 * The same region form also carries the blocks of {@link GENERATED_BLOCKS}, which come from no
 * profile row: `<!-- profile:begin catalog-themes -->` lists each catalog theme's look, one
 * bullet per theme, from `packages/catalog/src/themes.gen.ts`, so the list follows the themes.
 *
 * A topic may also carry a SERVABILITY DECLARATION — `---`-delimited frontmatter
 * for the whole topic, a `<!-- capability: … -->` marker for one section, or a
 * `<!-- capability:begin … -->` passage for a run of lines. Per-code requirements
 * come from each diagnostic registry row's `requires`.
 * These state which deployment can serve the artifact. Declarations are generator
 * input, not the agent's guidance: they are read, then stripped from the served
 * text, so what is hashed and shipped is what is read. They leave through
 * `SERVING_CONTRACT`, which the runtime serving boundary evaluates per
 * deployment; nothing here filters anything.
 *
 * A DECLARATION THAT CANNOT BE READ REFUSES — see {@link
 * assertNoServedDeclaration} (frontmatter spelling) and {@link
 * CAPABILITY_DECLARATION_SHAPED} / {@link declarationAttempt} (the `capability:`
 * spelling, in a contract source and in served text alike). In SERVED TEXT that
 * check is a symptom rule over an observable output and it is as total as its
 * recognizer. In a CONTRACT SOURCE it is a BEST-EFFORT ERGONOMIC DIAGNOSTIC — a
 * near miss gets a coded refusal where it was typed, but the completeness
 * guarantee for contract declarations is the `[capgate census]` block in
 * `packages/authoring-surface/test/capability-gated-serving.test.ts` ("the gated set IS the
 * declaring set" + the expression coupling), which is total because it asks a
 * closed question rather than guessing an author's intent. {@link
 * declarationAttempt} carries the full ruling and the accepted escapes.
 *
 * A run `<!-- photo-tools:begin -->` … `<!-- photo-tools:else -->` … `<!-- photo-tools:end -->` holds
 * two texts: the first for a conversation with the photo tools, the second for every other. It is
 * resolved here ({@link photoToolsCorpus}), not by the posture: two conversations of one deployment
 * differ. A set whose topics hold one is emitted with the second text, and with its `photoTools` set.
 *
 * The bundle version is the **blake3 of the sorted SERVED topic texts** —
 * the same blake3 the graph merkle uses. Served, not on-disk: the hash is taken
 * after declarations are stripped, so a profile-block edit moves it and adding a
 * declaration does not. See {@link bundleVersion}. karstd serves that version
 * alongside the bundle; CI `cmp`-fails on drift (the #21a gate).
 *
 * Each valid combination of instruction options gets its own guidance (`INSTRUCTION_SET_GUIDANCE`):
 * `default` is the corpus, and a combination holding options with
 * `prompts/variants/<id>/guidance/<topic>.md` files has the corpus with those section changes
 * applied in option order (`guidance-variant.mjs`), run through the same pipeline, with its own
 * version and projection contract. A combination without guidance files has the default's.
 *
 *   node scripts/gen-guidance.mjs                  # regenerate guidance.gen.ts
 *   node scripts/gen-guidance.mjs --check          # exit 1 if anything drifts
 *   node scripts/gen-guidance.mjs --print-version  # print the fresh bundle version
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";

import {
  applyGuidanceVariant,
  guidanceChangeTargets,
  readVariantGuidance,
} from "./guidance-variant.mjs";
import {
  checkOptionConflicts,
  checkOptionGroups,
  combinationKey,
  OPTION_GROUPS_FILE,
  optionCombinations,
  optionGroupLine,
  readOptionGroups,
} from "./instruction-options.mjs";
import { nameProblems, proseNames, readNameAuthorities } from "./model-text-names.mjs";
import { writeFileIfChanged } from "./write-if-changed.mjs";

import {
  assertStrictGuidanceSurfaces,
  parseStrictGuidanceFences,
} from "../packages/authoring-surface/src/guidance-fences.ts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(scriptDir);

const SRC_DIR = path.join(repoRoot, "packages", "authoring-surface", "guidance");
const OUT = path.join(repoRoot, "packages", "authoring-surface", "src", "guidance.gen.ts");
/** `prompts/variants/<id>/`: each instruction option's directory; its `guidance/` holds its topic changes. */
const VARIANTS_DIR = path.join(repoRoot, "packages", "authoring-surface", "prompts", "variants");
const REGISTRY_SOURCE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "registry",
  "diagnostics.ts",
);
const PROFILE_SOURCE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "registry",
  "profile.ts",
);

/** Shared empty default for every `overlays` parameter — a live-path →
 *  staged-path `Map`, unpopulated on the default invocation. */
const EMPTY_OVERLAYS = new Map();

/**
 * CLI: `--overlay <live-path>=<staged-path>` (repeatable) + `--output-root
 * <dir>`. Default invocation (`node scripts/gen-guidance.mjs
 * [--check|--print-version]`) is UNCHANGED — no overlay applies and every
 * read/write stays at its live location. Both path
 * halves are resolved relative to the repo root. `--overlay` without
 * `--output-root` refuses — staged content must never land in the live tree.
 */
function parseOverlayArgs(argv) {
  const overlays = new Map();
  let outputRoot = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--overlay") {
      const spec = argv[++i];
      if (spec === undefined) throw new Error("--overlay requires <live-path>=<staged-path>");
      const eq = spec.indexOf("=");
      if (eq === -1) throw new Error(`--overlay must be <live-path>=<staged-path>, got: ${spec}`);
      const live = spec.slice(0, eq);
      const staged = spec.slice(eq + 1);
      if (live.length === 0 || staged.length === 0) {
        throw new Error(`--overlay must have non-empty live and staged paths, got: ${spec}`);
      }
      const livePath = path.resolve(repoRoot, live);
      if (overlays.has(livePath)) {
        throw new Error(`--overlay names ${live} more than once`);
      }
      overlays.set(livePath, path.resolve(repoRoot, staged));
    } else if (argv[i] === "--output-root") {
      const dir = argv[++i];
      if (dir === undefined) throw new Error("--output-root requires a directory argument");
      outputRoot = path.resolve(repoRoot, dir);
    } else if (argv[i] !== "--check" && argv[i] !== "--print-version") {
      throw new Error(`unknown argument: ${argv[i]}`);
    }
  }
  if (overlays.size > 0 && outputRoot === null) {
    throw new Error(
      "--overlay requires --output-root — staged content must never write into the live tree",
    );
  }
  return { overlays, outputRoot };
}

/** Resolve one live input through the overlay map and record that the left side
 *  was genuinely consulted. The consumption set is checked after the complete
 *  render, so a typo cannot silently fall back to the live corpus. */
function overlaidInput(livePath, overlays, consumed) {
  const staged = overlays.get(livePath);
  if (staged === undefined) return livePath;
  consumed.add(livePath);
  return staged;
}

function assertAllOverlaysConsumed(overlays, consumed) {
  const unused = [...overlays.keys()].filter((livePath) => !consumed.has(livePath));
  if (unused.length === 0) return;
  throw new Error(
    `overlay left-hand path ${unused.map((p) => path.relative(repoRoot, p)).join(", ")} ` +
      `${unused.length === 1 ? "was" : "were"} not consumed by the full bundle render`,
  );
}

/** `livePath`, rerooted under `outputRoot` (preserving its path relative to
 *  the repo root) when one is given; otherwise `livePath` unchanged. */
function rerootedOutput(livePath, outputRoot) {
  return outputRoot === null ? livePath : path.join(outputRoot, path.relative(repoRoot, livePath));
}

/**
 * `@karst/app-host/feature-flags`, reached by FILE rather than by package
 * specifier: a `.mjs` script under `scripts/` is not a workspace package, so the
 * specifier does not resolve from here — the same reason the
 * `guidance-fences.ts` import above is a relative path. The module is fully
 * erasable and imports clean, the same property `registry/profile.ts` relies on below.
 */
const FEATURE_FLAGS_MODULE = path.join(repoRoot, "packages", "app-host", "src", "feature-flags.ts");

/**
 * blake3, resolved through the workspace's ONE hash binding (`@karst/crypto`).
 * This used to reach `hash-wasm` directly through `@karst/graph`'s
 * dependency; that pin moved into the seam when the browser shell needed a
 * WASM-free branch, and this script must follow it or it hashes
 * through a package that no longer declares the dependency.
 */
const { jsCanonicalHasher } = await import(
  pathToFileURL(path.join(repoRoot, "packages", "crypto", "src", "js-primitives.ts"))
);
const { formatCanonicalId } = await import(
  pathToFileURL(path.join(repoRoot, "packages", "crypto", "src", "canonical.ts"))
);

/** The authored guidance topics; each name owns one Markdown source. */
export const HAND_WRITTEN = [
  "application",
  "asking-the-user",
  "attached-programs",
  "auth",
  "data",
  "design",
  "gaps-and-restrictions",
  "programs",
  "revisions",
  "server-operations",
  "server-rendering",
  "solid",
  "storage",
  "templates",
  "themes",
];

/** The served diagnostic registry rows, loaded through tsx so the module's extensionless
 *  imports resolve. */
async function registryRows() {
  const { REGISTRY } = await tsImport(REGISTRY_SOURCE, import.meta.url);
  const rows = Object.values(REGISTRY);
  if (rows.length === 0) throw new Error(`no REGISTRY rows read from ${REGISTRY_SOURCE}`);
  return rows;
}

// ---------------------------------------------------------------------------
// `catalog` topic — generated from the @karst/catalog contract sources.
// ---------------------------------------------------------------------------

/**
 * One contract source's servability declaration — the SAME grammar the topic
 * frontmatter and the section markers use, so there is one expression language
 * for the whole projection.
 *
 *   `// capability: requires storageEnabled`
 *   `// capability: requires authEnabled and authSignup = invite`
 *
 * WHY IT LIVES IN A COMMENT AND NOT IN THE CONTRACT OBJECT. The requirement is
 * about TEACHING, not about admission: a `<Image blob={…}/>` still
 * admits under `storageEnabled=false`, it is simply not taught. Putting the
 * declaration in the runtime contract would put a posture into the object the
 * gate reads, which is the one thing this leg must not do.
 *
 * THIS REPLACES `AUTH_UI_NOT_TAUGHT`, a hand-kept `Set` of three names that
 * withheld the auth trio at GENERATION time. That set was the defect case 4
 * pins: the corpus it produced was the artifact a deployment WITH auth on also
 * received, so "not taught" was baked into the bytes rather than decided per
 * deployment. The three names now carry `requires: authEnabled` (and
 * `InviteMember` its signup-mode conjunct) and the corpus carries all 58 roster
 * names; withholding moves to serve time.
 */
const CONTRACT_CAPABILITY = /^\/\/ capability: (requires|unless) (.+)$/m;

/** The one legal spelling, written once, so a refusal cannot advertise a form
 *  this reader rejects — the same discipline {@link admittedSpellings} applies to
 *  the marker forms. */
const CONTRACT_CAPABILITY_SPELLING =
  "`// capability: requires <expression>` or `// capability: unless <expression>`, " +
  "alone on its own line, with exactly one space after `//` and after the colon";

/**
 * THE ONE READER of a contract source's servability declaration — extractor and
 * validator in the same pass, which is the point.
 *
 * They used to be one line (`CONTRACT_CAPABILITY.exec(src)`) and no validator at
 * all, and that is exactly how the defect got in: an exact-match opener over a
 * whole file cannot tell "this source declares nothing" from "this source
 * declares something I could not read". A driver reproduced it — one extra space
 * on `sign-in.ts` (`//  capability: requires authEnabled`) and the generator
 * exits 0 having written a bundle where `SignIn` is ungated and the record count
 * silently drops from six to five.
 *
 * `attachment.ts` refused the identical mistype, because {@link readContract}
 * derives `blobSurfaced` from the `./content-ref` import and demands a
 * declaration from anything that surfaces a stored blob. THAT ASYMMETRY IS THE
 * REAL DEFECT and it is not fixable in kind: there is no structural dual on the
 * auth side, deliberately. `user-menu.ts` says "catalog must not import
 * `@karst/identity`" and `invite-member.ts` says its role list "mirrors the
 * host `inviteRoles` allowlist by contract-of-use (documented, not imported)", so
 * an auth-UI contract is by design indistinguishable from any other contract by
 * its imports. THIS READER THEREFORE CANNOT NOTICE A DECLARATION NOBODY WROTE,
 * nor one written in free-form English it does not recognise — that is owned by
 * the `[capgate census]` block in
 * `packages/authoring-surface/test/capability-gated-serving.test.ts`, which compares the gated
 * set against the roster the leg means and each tree against its source's own
 * declaration text. What this reader owns is the ergonomic half: a near miss
 * refuses at the line that has it, with a code and the legal spelling, instead of
 * evaporating. (The one grouping that names the trio,
 * `src/a11y/fixtures/wave-au.ts`, groups by DELIVERY WAVE — a fourth auth-UI
 * contract landing in a later wave would not join it, so keying on it would be a
 * derivation that is true today and silently wrong later, which is worse than
 * none.) The rules below are therefore what the auth side gets AT THIS READER,
 * and they happen to cover the blob side too — with the census carrying the
 * completeness the reader cannot.
 *
 * A SECOND declaration refuses as well: `exec` takes the first match and drops
 * the rest, so two declarations in one source were two answers to one question
 * with one of them silently discarded.
 *
 * @returns {{ key: string, value: string, source: string } | null}
 */
export function readContractDeclaration(file, src, vocabulary = NO_DEPLOYMENT_VOCABULARY) {
  const source = path.basename(file);
  const lines = src.split("\n");
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!readsAsDeclaration(line, vocabulary)) continue;
    const exact = CONTRACT_CAPABILITY.exec(line);
    if (exact === null) {
      declError(
        CAPABILITY_REFUSAL.CONTRACT_DECLARATION_MALFORMED,
        source,
        i + 1,
        `${JSON.stringify(line)} reads as a servability declaration and is not one, so it ` +
          "declares nothing and this contract joins the taught roster ungated. The spelling is " +
          `${CONTRACT_CAPABILITY_SPELLING}. If the line is genuinely prose about capabilities, ` +
          "reword it — the generator cannot tell the two apart and a near miss is silent " +
          "(silence is not a disposition). It reads as one either because it carries " +
          "`capability:` and a declaration keyword, or because it names a deployment " +
          "configuration field in a requirement the generator can parse — see " +
          "`readsAsDeclaration`",
      );
    }
    found.push({ key: exact[1], value: exact[2].trim(), source, line: i + 1 });
  }
  if (found.length > 1) {
    declError(
      CAPABILITY_REFUSAL.CONTRACT_DECLARATION_DUPLICATE,
      source,
      found[1].line,
      `a second servability declaration; the first is at line ${found[0].line}. One declaration ` +
        "per contract, combined with `and`/`or`, or the source carries two answers to one " +
        "question and only the first is read",
    );
  }
  if (found.length === 0) return null;
  return { key: found[0].key, value: found[0].value, source };
}

/** Extract `{ name, events, requiredProps, enumProps }` from one contract source
 *  file. The events keys are read with a brace-aware scan of the `events: { … }`
 *  object so nested `z.object({ … })` payload schemas never leak inner keys;
 *  `enumProps` carries the closed value domains (e.g. Stack `direction`). */
export function readContract(file, vocabulary = NO_DEPLOYMENT_VOCABULARY) {
  const src = fs.readFileSync(file, "utf8");
  const name = /name:\s*"([^"]+)"/.exec(src)?.[1];
  if (!name) throw new Error(`no name in ${file}`);
  const label = `${name} (${path.basename(file)})`;
  const requiredProps = extractStringArray(src, "requiredProps");
  const events = extractEventKeys(src);
  const props = extractProps(src, label);
  const propNames = new Set(props.map((prop) => prop.key));
  const missingRequired = requiredProps.filter((prop) => !propNames.has(prop));
  if (missingRequired.length) {
    throw new Error(
      `${name} requiredProps missing from generated prop surface: ${missingRequired.join(", ")}`,
    );
  }
  const children = extractChildren(file, src, name);
  // Read the contract's OWN tier (assembled, or transcribed for members
  // like Tabs) — never a hard-coded default — so the roster counts below stay
  // truthful as transcribed names accrue.
  const tier = /\btier:\s*"(\w+)"/.exec(src)?.[1] ?? "assembled";
  // Validated in the same pass that extracts it, so a line that READS as a
  // declaration can no longer be dropped between the two — see
  // {@link readContractDeclaration} for the reproduction that forced this.
  const declaration = readContractDeclaration(file, src, vocabulary);
  // DERIVED, never a name list: a blob-surfaced contract is one that imports the
  // stored-blob value schema. This is the structural half of the blob-contract rule —
  // a fourth blob contract refuses at generation until somebody decides what a
  // storage-off deployment should be taught about it, rather than joining the
  // taught roster in silence. There is no equivalent derivation on the auth
  // side, and that is stated rather than papered over: nothing in a contract
  // source marks it as auth-UI, so the three auth declarations are authored and
  // a fourth auth-UI contract would join the roster untagged. What DOES cover
  // the auth side is the symptom rule in `readContractDeclaration`: it cannot
  // notice a declaration nobody wrote, but a declaration written wrong now
  // refuses instead of evaporating.
  const blobSurfaced = /from "\.\/content-ref"/.test(src);
  if (blobSurfaced && declaration === null) {
    throw new Error(
      `gen-guidance: ${path.basename(file)} (${name}) surfaces a stored blob value (it imports ` +
        "`./content-ref`) but declares no servability requirement. Storage-off deployments cannot " +
        "serve it, so teaching it is teaching a control the deployment cannot honour. Add " +
        "`// capability: requires storageEnabled` — or, if it is genuinely posture-neutral, say " +
        "why in the contract source and widen this rule deliberately (silence is not a " +
        "disposition)",
    );
  }
  return {
    name,
    tier,
    events,
    requiredProps,
    props,
    children,
    capability: declaration,
  };
}

/** The top-level `ContractDef.children` field, if present:
 *  `{ kind: "inline" | "nodes", components?: [...], arity?: "exactly-one" }`.
 *  Distinct from the inline
 *  `children` *prop* (`children: z.optional(…)`) and `references: ["children"]` —
 *  only the field is `children: { kind: … }`. Returns `null` when absent (the 11
 *  contracts that declare no children).
 *
 * Named spreads are resolved from their imported source leaf. This is what lets
 * FormField's ordinary contract and semantic host share one control-slot
 * authority without making this generator transcribe the roster or arity.
 * Production contracts export `Name`; the older generator fixtures export
 * `NameContract`. The binding and its own `name` must agree before either may
 * supply children. */
function extractChildren(file, src, contractName) {
  const exportedObject = /\bexport\s+const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+)?\s*=\s*\{/g;
  const contractBindings = new Set([contractName, `${contractName}Contract`]);
  const declarations = [...src.matchAll(exportedObject)].filter((declaration) =>
    contractBindings.has(declaration[1]),
  );
  if (declarations.length === 0) {
    throw new Error(`gen-guidance: ${path.basename(file)}: no exported contract ${contractName}`);
  }
  if (declarations.length > 1) {
    throw new Error(
      `gen-guidance: ${path.basename(file)}: ambiguous exported contract ${contractName}: ` +
        declarations.map((declaration) => declaration[1]).join(", "),
    );
  }
  const declaration = declarations[0];
  const structuralSrc = stripLineComments(src.slice(declaration.index));
  const equals = structuralSrc.indexOf("=");
  const open = structuralSrc.indexOf("{", equals + 1);
  const contractBody = balancedBraceBody(
    structuralSrc,
    open,
    `${path.basename(file)} exported contract ${declaration[1]}`,
  );
  const declaredName = objectSegments(contractBody)
    .map((segment) => /^name:\s*"([^"]+)"$/.exec(segment)?.[1])
    .find((name) => name !== undefined);
  if (declaredName !== contractName) {
    throw new Error(
      `gen-guidance: ${path.basename(file)}: exported contract ${declaration[1]} names ` +
        `${declaredName ?? "nothing"}, expected ${contractName}`,
    );
  }
  const childrenSegment = objectSegments(contractBody).find((segment) =>
    /^children:\s*\{/.test(segment),
  );
  if (childrenSegment === undefined) return null;

  const childrenOpen = childrenSegment.indexOf("{");
  const body = balancedBraceBody(childrenSegment, childrenOpen, `${path.basename(file)} children`);
  const members = objectMembers(file, src, body, new Set());
  if (members.kind !== "inline" && members.kind !== "nodes") {
    throw new Error(
      `gen-guidance: ${path.basename(file)}: unsupported children kind ${members.kind}`,
    );
  }
  return {
    kind: members.kind,
    components: members.components ?? [],
    ...(members.arity === undefined ? {} : { arity: members.arity }),
  };
}

/** Body inside the `{` at `open`, retaining nested object/array expressions. */
function balancedBraceBody(src, open, label) {
  let depth = 1;
  let quote = null;
  let escaped = false;
  let body = "";
  for (let i = open + 1; i < src.length; i++) {
    const ch = src[i];
    if (quote !== null) {
      body += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      body += ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return body;
    }
    body += ch;
  }
  throw new Error(`gen-guidance: ${label}: unclosed object literal`);
}

/** Split an object literal into source-order top-level members. */
function objectSegments(body) {
  const segments = [];
  let current = "";
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (const ch of body) {
    if (quote !== null) {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      if (current.trim()) segments.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function namedImport(src, localName, fromFile) {
  for (const match of src.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*"([^"]+)"\s*;/g)) {
    for (const raw of match[1].split(",")) {
      const binding = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(
        raw.trim(),
      );
      if (binding === null || (binding[2] ?? binding[1]) !== localName) continue;
      if (!match[2].startsWith(".")) {
        throw new Error(
          `gen-guidance: ${path.basename(fromFile)}: children spread ${localName} must resolve ` +
            "from a relative catalog leaf",
        );
      }
      const unresolved = path.resolve(path.dirname(fromFile), match[2]);
      const candidates = path.extname(unresolved)
        ? [unresolved]
        : [`${unresolved}.ts`, path.join(unresolved, "index.ts")];
      const resolved = candidates.find((candidate) => fs.existsSync(candidate));
      if (resolved === undefined) {
        throw new Error(
          `gen-guidance: ${path.basename(fromFile)}: cannot resolve children spread ${localName} ` +
            `from ${match[2]}`,
        );
      }
      return { exportedName: binding[1], file: resolved };
    }
  }
  return null;
}

function importedObjectMembers(file, src, localName, seen) {
  const imported = namedImport(src, localName, file);
  if (imported === null) {
    throw new Error(
      `gen-guidance: ${path.basename(file)}: children spread ${localName} is not a named import`,
    );
  }
  const identity = `${imported.file}#${imported.exportedName}`;
  if (seen.has(identity)) {
    throw new Error(`gen-guidance: cyclic children-slot spread at ${identity}`);
  }
  const leaf = fs.readFileSync(imported.file, "utf8");
  const declaration = new RegExp(`\\bexport\\s+const\\s+${imported.exportedName}\\b`).exec(leaf);
  if (declaration === null) {
    throw new Error(`gen-guidance: ${identity}: no exported const object leaf`);
  }
  const equals = leaf.indexOf("=", declaration.index + declaration[0].length);
  const open = leaf.indexOf("{", equals + 1);
  if (equals === -1 || open === -1) {
    throw new Error(`gen-guidance: ${identity}: exported const has no object literal`);
  }
  const nextSeen = new Set(seen);
  nextSeen.add(identity);
  return objectMembers(imported.file, leaf, balancedBraceBody(leaf, open, identity), nextSeen);
}

/** Read the ContractDef children subset using ordinary object-spread order. */
function objectMembers(file, src, body, seen) {
  const out = {};
  for (const raw of objectSegments(stripLineComments(body))) {
    const spread = /^\.\.\.([A-Za-z_$][\w$]*)$/.exec(raw);
    if (spread !== null) {
      Object.assign(out, importedObjectMembers(file, src, spread[1], seen));
      continue;
    }
    const member = /^([A-Za-z_$][\w$]*):\s*([\s\S]+)$/.exec(raw);
    if (member === null) {
      throw new Error(`gen-guidance: ${path.basename(file)}: unparsed children member ${raw}`);
    }
    const [, key, value] = member;
    if (key === "kind") {
      const literal = /^"([^"]+)"(?:\s+as\s+const)?$/.exec(value.trim());
      if (literal === null)
        throw new Error(`gen-guidance: ${path.basename(file)}: children.kind is not literal`);
      out.kind = literal[1];
    } else if (key === "components") {
      const array = /(?:Object\.freeze\(\s*)?\[([\s\S]*?)\]/.exec(value);
      if (array === null)
        throw new Error(
          `gen-guidance: ${path.basename(file)}: children.components is not an array`,
        );
      out.components = [...array[1].matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)].map((match) =>
        JSON.parse(`"${match[1]}"`),
      );
    } else if (key === "arity") {
      const literal = /^"([^"]+)"(?:\s+as\s+const)?$/.exec(value.trim());
      if (literal?.[1] !== "exactly-one") {
        throw new Error(
          `gen-guidance: ${path.basename(file)}: unsupported children.arity ${value.trim()}`,
        );
      }
      out.arity = literal[1];
    } else {
      throw new Error(`gen-guidance: ${path.basename(file)}: unsupported children member ${key}`);
    }
  }
  return out;
}

/** Brace/paren/bracket-aware inner text of the block opened by `marker` (which
 *  must end at its opening `{`), up to the matching close — nested content kept. */
function extractBlock(src, marker) {
  const start = src.indexOf(marker);
  if (start === -1) return "";
  let depth = 1; // just consumed the marker's opening `{`
  let body = "";
  for (let i = start + marker.length; i < src.length && depth > 0; i++) {
    const ch = src[i];
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") {
      depth--;
      if (depth === 0) break;
    }
    if (depth > 0) body += ch;
  }
  return body;
}

/** Drop `//` line comments from a code region, leaving string/template literals
 *  intact (a `//` inside a quoted string is not a comment). Contracts now carry
 *  per-prop `// …` doc comments; without this the comma-split and the
 *  `key: expr` regex in `extractProps` would corrupt or silently drop the
 *  commented prop. Only line comments occur inside a `props: z.object({ … })`
 *  body, so block `/* … *\/` comments are not handled. */
function stripLineComments(code) {
  let out = "";
  let quote = null; // the open quote char while inside a string literal, else null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < code.length) out += code[++i]; // keep the escaped char
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
    } else if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i++; // skip to end of line
      if (i < code.length) out += "\n"; // preserve line structure
    } else {
      out += ch;
    }
  }
  return out;
}

/** Classify one zod expression into the compact display domain the agent reads.
 *  Recurses through `z.union([ … ])` so a union renders its MEMBER domains
 *  (e.g. `boolean | "indeterminate"`) — not the bare container word `array`,
 *  which is meaningless to the product agent. `z.literal(x)` renders `x` verbatim
 *  (so a string literal keeps its quotes, matching the enum-domain style); union
 *  members are de-duplicated in source order (e.g. Select `options`, two
 *  `z.array(…)` arms, collapses to `array`). Leading `z.optional(` is stripped by
 *  the caller; a residual trailing `)` sits outside the scanned union array. */
function zodDomain(expr) {
  expr = expr.trim();
  if (expr === "blobValueSchema") return "{ ref: string; name?: string }";
  // Peel Zod Mini wrappers that do not change the display domain.
  const readonlyMatch = /^z\.readonly\(([\s\S]*)\)$/.exec(expr);
  if (readonlyMatch) return zodDomain(readonlyMatch[1]);
  const optionalMatch = /^z\.optional\(([\s\S]*)\)$/.exec(expr);
  if (optionalMatch) return zodDomain(optionalMatch[1]);
  const enumMatch = /^z\.enum\(\[([^\]]*)\]\)/.exec(expr);
  if (enumMatch)
    return [...enumMatch[1].matchAll(/"([^"]*)"/g)].map((x) => `"${x[1]}"`).join(" | ");
  const litMatch = /^z\.literal\(\s*([\s\S]+?)\s*\)/.exec(expr);
  if (litMatch) return litMatch[1];
  if (expr.startsWith("z.string(")) return "string";
  if (expr.startsWith("z.number(")) return "number";
  if (expr.startsWith("z.boolean(")) return "boolean";
  if (expr.startsWith("z.array(")) return "array";
  if (expr.startsWith("z.tuple(")) return "tuple";
  if (expr.startsWith("z.union(")) {
    const seen = [];
    for (const member of unionMembers(expr)) {
      const d = zodDomain(member);
      if (!seen.includes(d)) seen.push(d);
    }
    return seen.length ? seen.join(" | ") : "value";
  }
  if (expr.startsWith("z.custom(")) return "function";
  const nullableMatch = /^z\.nullable\(([\s\S]*)\)$/.exec(expr);
  if (nullableMatch) return `${zodDomain(nullableMatch[1])}?`;
  return "value";
}

/** The top-level member expressions of a `z.union([ … ])` — the arms of the
 *  first `[ … ]`, split on brace/paren/bracket-depth-0 commas so nested
 *  `z.object({ … })` / `z.array(…)` arms stay intact. */
function unionMembers(expr) {
  const open = expr.indexOf("[");
  if (open === -1) return [];
  let depth = 0;
  let body = "";
  for (let i = open; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "[" || ch === "(" || ch === "{") depth++;
    else if (ch === "]" || ch === ")" || ch === "}") {
      depth--;
      if (depth === 0) break; // closed the union's array literal
    }
    if (i > open && depth >= 1) body += ch;
  }
  const members = [];
  let cur = "";
  let d = 0;
  for (const ch of body) {
    if (ch === "[" || ch === "(" || ch === "{") d++;
    else if (ch === "]" || ch === ")" || ch === "}") d--;
    if (ch === "," && d === 0) {
      members.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) members.push(cur);
  return members.map((m) => m.trim());
}

/**
 * Resolve the `props` object body for extractProps.
 * Assembled contracts inline `props: z.object({ … })`,
 * `props: z.strictObject({ … })`, or the exact fenced
 * `props: contractObject({ … })` form.
 * Machinery contracts use a named schema `props: FooPropsSchema`
 * defined as `export const FooPropsSchema = z.object({ … })` in the same file.
 * Fails loud when the schema cannot be resolved (no silent empty body).
 */
function propsObjectBody(src, label = "contract") {
  for (const constructor of ["object", "strictObject"]) {
    const inline = extractBlock(src, `props: z.${constructor}({`);
    if (inline) return stripLineComments(inline);
  }
  const fenced = extractBlock(src, "props: contractObject({");
  if (fenced) return stripLineComments(fenced);
  const ref = /\bprops:\s*([A-Za-z_]\w*)\s*,/.exec(src);
  if (!ref) {
    throw new Error(
      `gen-guidance: ${label}: no props schema found ` +
        `(expected props: z.object({…}), z.strictObject({…}), ` +
        `contractObject({…}), or props: NamePropsSchema)`,
    );
  }
  const schemaName = ref[1];
  // Prefer the export form used by machinery contract leaves.
  for (const constructor of ["object", "strictObject"]) {
    const fromExport = extractBlock(src, `export const ${schemaName} = z.${constructor}({`);
    if (fromExport) return stripLineComments(fromExport);
    const fromConst = extractBlock(src, `const ${schemaName} = z.${constructor}({`);
    if (fromConst) return stripLineComments(fromConst);
  }
  throw new Error(
    `gen-guidance: ${label}: could not resolve named props schema '${schemaName}' ` +
      `(expected export const ${schemaName} = z.object({…}) or z.strictObject({…}))`,
  );
}

/** The full prop surface of the `props: z.object({ … })` / `z.strictObject({ … })`
 *  block: every top-level
 *  prop with its name, optional flag, and a compact type (an enum shows its closed
 *  option domain). A `never`-safe depth-aware split isolates top-level props so
 *  nested payload keys (e.g. Select `options`' `{ value, label }`) do not leak.
 *  Returns `{ key, optional, type }[]` — the surface an agent must not have to guess.
 *  Fails loud on unparsed non-empty segments or an empty prop surface (including
 *  all-optional contracts that still declare className etc.). */
function extractProps(src, label = "contract") {
  const block = propsObjectBody(src, label);
  // Split the object body into top-level `key: expr` segments (commas at depth 0).
  const segs = [];
  let cur = "";
  let depth = 0;
  for (const ch of block) {
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      segs.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) segs.push(cur);

  const out = [];
  for (const seg of segs) {
    if (!seg.trim()) continue;
    const m = /^\s*(\w+):\s*([\s\S]+?)\s*$/.exec(seg);
    if (!m) {
      throw new Error(`gen-guidance: ${label}: unparsed prop segment: ${seg.trim().slice(0, 120)}`);
    }
    const key = m[1];
    let expr = m[2];
    const optional = expr.startsWith("z.optional(");
    if (optional) expr = expr.replace(/^z\.optional\(\s*/, "");
    // A bare identifier is a same-file schema alias (e.g. `nonBlankString`):
    // substitute its `const` initializer so the domain classifier sees the
    // underlying z.* expression. Imported names stay unresolved → "value".
    const aliasName = /^([A-Za-z_$][\w$]*)\)*$/.exec(expr)?.[1];
    if (aliasName) {
      const alias = new RegExp(`const ${aliasName}\\s*=\\s*(z\\.[\\s\\S]*?);\\n`).exec(src);
      if (alias) expr = alias[1];
    }
    out.push({ key, optional, type: zodDomain(expr) });
  }
  if (out.length === 0) {
    throw new Error(
      `gen-guidance: ${label}: props schema parsed zero top-level props ` +
        `(all-optional contracts must still list every prop, e.g. className)`,
    );
  }
  return out;
}

/** Top-level keys of the `events: { … }` object — identifiers at brace depth 1. */
function extractEventKeys(src) {
  const marker = "events: {";
  const start = src.indexOf(marker);
  if (start === -1) return [];
  let depth = 1; // just consumed the opening `{`
  let top = "";
  for (let i = start + marker.length; i < src.length && depth > 0; i++) {
    const ch = src[i];
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") {
      depth--;
      if (depth === 0) break;
    } else if (depth === 1) top += ch;
  }
  return [...top.matchAll(/(\w+)\s*:/g)].map((m) => m[1]);
}

/** Parse `<field>: ["a", "b"]` into its string members. */
function extractStringArray(src, field) {
  const m = new RegExp(`${field}:\\s*\\[([^\\]]*)\\]`).exec(src);
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
}

// ---------------------------------------------------------------------------
// Profile member blocks — marker-delimited regions INSIDE the hand-authored
// topics, generated from the Solid-shaped profile registry.
//
// The two topics above are generated whole. These are not: a construct's member
// list is one paragraph inside a topic whose surrounding prose is authored, so
// the registry owns the region between its markers and nothing else. That is
// the whole point — `server-operations.md` taught `run(...)`, `reset()` and
// `state.status` for nine days after all three were retired, while every
// other sentence in the section stayed correct.
//
// This is also the registry's ONLY production consumer: without it a row could
// be perfectly executed at normalization and still teach the agent nothing.
// ---------------------------------------------------------------------------

/** Marker lines, exact. Anything near-but-not-these is refused, see `applyOne`. */
const PROFILE_BEGIN = /^<!-- profile:begin (\S+) -->$/;
const PROFILE_END = /^<!-- profile:end (\S+) -->$/;

const { CATALOG_THEMES } = await import(
  pathToFileURL(path.join(repoRoot, "packages", "catalog", "src", "themes.gen.ts")).href
);
/** The generated blocks by name: the catalog themes' looks, one bullet each. */
export const GENERATED_BLOCKS = new Map([
  ["catalog-themes", CATALOG_THEMES.map((theme) => `- ${theme.look}`).join("\n")],
]);
/**
 * One section's servability declaration: what the deployment must be for the
 * section to be served at all. `requires`/`unless` and the expression grammar are
 * the frontmatter's, so a topic-wide and a section-wide requirement are written
 * the same way and read by the same parser (see {@link parseRequirement}).
 */
const CAPABILITY_SECTION = /^<!-- capability: (requires|unless) (.+) -->$/;
/**
 * A PASSAGE — the run of lines between the two markers, gated as a unit.
 *
 * WHY THE SECTION UNIT IS NOT ENOUGH, measured on the corpus this task
 * declares against. `seeding.md` carries two auth-off passages. One is three
 * comment lines *inside* a fenced `tsx` example; the other is the tail of a
 * bullet whose head (*"`requires` is mandatory"*) is true at every posture. A
 * `## `-scoped requirement would take the whole `### Rules` section with it and
 * cannot reach inside a fence at all, so declaring these two at section
 * granularity would withhold correct, posture-neutral guidance at `10` and `11`.
 *
 * A PASSAGE MAY SIT INSIDE A FENCE, and a section marker still may not. The two
 * rules differ because the stripping does. A section marker is a TAG: it names
 * the enclosing section and is then removed, so one inside a fenced example
 * would silently delete a line of code the agent is meant to read. A passage
 * marker is a DELIMITER: removing it is the whole mechanism, and the lines it
 * wraps are exactly the lines whose serving is in question. The refusal that
 * keeps the first case honest would, applied to the second, make an entire
 * teaching channel undeclarable.
 */
const CAPABILITY_PASSAGE_BEGIN = /^<!-- capability:begin (requires|unless) (.+) -->$/;
/** The passage's closing delimiter. Carries no expression — the opener owns it. */
const CAPABILITY_PASSAGE_END = /^<!-- capability:end -->$/;
/** The TOTAL trigger: a line carrying either token must BE a marker line. */
const COMMENT_SHAPED = /<!--|-->/;

/** The authored corpus checked by the marker rules. */
const HAND_AUTHORED_CORPUS = "hand-authored";

/**
 * Every admitted comment form lives in this table. Any line carrying `<!--`
 * or `-->` must match one of these forms exactly. The decision and refusal
 * message use the same rows, so a refusal advertises only admitted forms.
 * Profile and capability markers belong to authored guidance sources.
 */
const MARKER_FORMS = Object.freeze([
  Object.freeze({
    kind: "profile:begin",
    pattern: PROFILE_BEGIN,
    spelling: "<!-- profile:begin <construct> -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  Object.freeze({
    kind: "profile:end",
    pattern: PROFILE_END,
    spelling: "<!-- profile:end <construct> -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  Object.freeze({
    kind: "capability",
    pattern: CAPABILITY_SECTION,
    spelling: "<!-- capability: requires <expression> -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  Object.freeze({
    kind: "capability",
    pattern: CAPABILITY_SECTION,
    spelling: "<!-- capability: unless <expression> -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  Object.freeze({
    kind: "capability:begin",
    pattern: CAPABILITY_PASSAGE_BEGIN,
    spelling: "<!-- capability:begin requires <expression> -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  Object.freeze({
    kind: "capability:begin",
    pattern: CAPABILITY_PASSAGE_BEGIN,
    spelling: "<!-- capability:begin unless <expression> -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  Object.freeze({
    kind: "capability:end",
    pattern: CAPABILITY_PASSAGE_END,
    spelling: "<!-- capability:end -->",
    corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
  }),
  // Resolved by `photoToolsCorpus` before the capability markers are read.
  ...["begin", "else", "end"].map((part) =>
    Object.freeze({
      kind: `photo-tools:${part}`,
      pattern: new RegExp(`^<!-- photo-tools:${part} -->$`, "u"),
      spelling: `<!-- photo-tools:${part} -->`,
      corpora: Object.freeze([HAND_AUTHORED_CORPUS]),
    }),
  ),
]);

/** Does `corpus` admit this kind? Derived — never a list a rule keeps of its own. */
function corpusAdmits(corpus, kind) {
  return MARKER_FORMS.some((form) => form.kind === kind && form.corpora.includes(corpus));
}

/**
 * What `corpus` admits, spelled from the same rows the decision uses, so a
 * refusal cannot advertise a form the refusing rule rejects. Empty is said in
 * words rather than as an empty list.
 */
function admittedSpellings(corpus) {
  const spellings = MARKER_FORMS.filter((form) => form.corpora.includes(corpus)).map(
    (form) => `\`${form.spelling}\``,
  );
  return spellings.length === 0 ? "no HTML comment of any form" : spellings.join(", ");
}

/**
 * Which form a comment-shaped line IS, or `null` for none of them. The single
 * authority both comment rules consult; neither re-states the grammar.
 *
 * @param {string} line
 * @returns {{ kind: string, match: RegExpExecArray } | null}
 */
function classifyCommentLine(line) {
  for (const form of MARKER_FORMS) {
    const match = form.pattern.exec(line);
    if (match) return { kind: form.kind, match };
  }
  return null;
}

/**
 * The line numbers strictly INSIDE a fenced block, from the corpus's one fence
 * authority (`packages/authoring-surface/src/guidance-fences.ts`).
 *
 * Backlog **#493(a)** — DISCHARGED HERE. This file used to keep its own fence
 * detector, `const FENCE = /^\s*```/`, toggled line by line: a third independent
 * definition of "is this line inside a code block", and a measurably different
 * one (a two-space-indented fence toggled it while the strict contract reports a
 * violation; a list-marker fence produced no event at all). Marker-in-fence
 * safety therefore rested on a looser regex agreeing with the lexical contract
 * by convention. It now asks the same parser `assertStrictGuidanceSurfaces`
 * asks, so there is one answer.
 *
 * A violation refuses HERE rather than degrading: `parseStrictGuidanceFences`
 * returns no fences when the text is malformed, and "no fences" would make every
 * marker read as outside one — fail-open on exactly the input the check exists
 * for. This also moves the lexical contract one stage earlier, onto the
 * hand-authored SOURCE, where it was previously enforced only on the served text
 * a stage later.
 */
function fenceSpans(markdown) {
  const inside = new Set();
  for (const fence of parseStrictGuidanceFences(markdown).fences) {
    for (let line = fence.line + 1; line < fence.endLine; line++) inside.add(line);
  }
  return inside;
}

function fencedLines(topic, markdown) {
  const violations = parseStrictGuidanceFences(markdown).violations;
  if (violations.length > 0) {
    const first = violations[0];
    markerError(topic, first.line, `${first.reason} (the served corpus's lexical fence contract)`);
  }
  return fenceSpans(markdown);
}

/**
 * What the completeness sentence adds, per `normalizationMemberAuthority`.
 *
 * A `Map` rather than an object literal so a row whose authority is spelled
 * `toString` cannot inherit a value off `Object.prototype`, and an unknown value
 * refuses in {@link renderProfileBlock} rather than rendering the bare sentence —
 * a new authority level must decide what the served text claims, not default into
 * the strongest reading of it.
 */
const AUTHORITY_CAVEAT = new Map([
  ["full", ""],
  ["partial", "; normalization does not enforce this list"],
  ["none", "; normalization enforces no member boundary here at all"],
]);

/**
 * One construct's block body — the marker-delimited region's whole content,
 * markers excluded. Generated from `authoredMembers` and nothing else: the
 * member spelling and the row's own one-line summary of it.
 *
 * The completeness sentence is the registry's judgment, which is the one thing
 * it owns. It deliberately does not claim the GATE refuses an
 * unlisted spelling — and now says so where it is not true, rather than leaving
 * one sentence to cover three different situations. `normalizationMemberAuthority` is
 * `partial` on 13 of the 17 rows and `none` on one: the registry knows which
 * lists the gate will not enforce, and until this carried it, the only consumer
 * of that field was the generator that validates it.
 */
export function renderProfileBlock(row) {
  if (!AUTHORITY_CAVEAT.has(row.normalizationMemberAuthority)) {
    throw new Error(
      `gen-guidance: ${row.construct}: normalizationMemberAuthority ` +
        `${JSON.stringify(row.normalizationMemberAuthority)} has no block wording — what the served sentence ` +
        "claims about the gate is a decision, and a new authority level has to make it",
    );
  }
  const lines = [
    `**\`${row.construct}\` — authored members** (` +
      "a spelling absent from this list is not a member" +
      `${AUTHORITY_CAVEAT.get(row.normalizationMemberAuthority)}):`,
    "",
  ];
  for (const member of row.authoredMembers) {
    lines.push(`- \`${member.member}\` — ${member.summary}`);
  }
  return lines.join("\n");
  // NOT rendered here, and the reason is worth more than the feature was:
  // two reviewers found that the block gives the agent no spelling that works,
  // and the obvious repair — echo each member's executed pin, which for the `fn`
  // lane is real admitting source — was built, and then refused by the D-1
  // contamination gate. The witnesses are written in Todo vocabulary
  // (`openTodos`, `listOpenTodos`, `props.title`), and V0.1's measured run may
  // not hand the agent the domain it is supposed to invent. Guidance echoing
  // executed evidence therefore needs the registry's witnesses re-written in
  // neutral vocabulary first — filed as #479, with the evidence, rather than
  // shipped with a filter that silently drops the examples it cannot show.
}

/**
 * The block per construct, keyed by row, read from the profile registry
 * `packages/authoring-surface/src/registry/profile.ts`; `lint-profile-registry.mjs` validates the same rows.
 *
 * A row with no authored members carries no block and needs no marker; the
 * profile lint refuses a members-bearing row that has none.
 *
 * A `.mjs` script importing a `.ts` module works because Node strips types
 * natively and the registry module is fully erasable (data, annotations, and
 * one `import type`). If a future edit makes it non-erasable this throws loudly
 * at generation rather than silently reading less.
 */
export async function profileBlocks() {
  const { PROFILE } = await import(pathToFileURL(PROFILE_SOURCE).href);
  const blocks = new Map();
  for (const row of Object.values(PROFILE)) {
    if (row.authoredMembers.length === 0) continue;
    blocks.set(row.construct, renderProfileBlock(row));
  }
  if (blocks.size === 0) {
    throw new Error(
      `gen-guidance: ${PROFILE_SOURCE} rendered zero member blocks — ` +
        "a coverage check over an empty population passes while checking nothing",
    );
  }
  for (const [name, body] of GENERATED_BLOCKS) blocks.set(name, body);
  return blocks;
}

/** Refuse with the topic and line, so a marker defect reads as one. */
function markerError(topic, lineNumber, why) {
  throw new Error(`gen-guidance: ${topic}:${lineNumber}: ${why}`);
}

/** Substitute one topic's marker regions; record where each construct landed. */
function applyOne(topic, markdown, blocks, placements) {
  const lines = markdown.split("\n");
  const inFence = fencedLines(topic, markdown);
  const out = [];
  let open = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;
    const begin = PROFILE_BEGIN.exec(line);
    const end = PROFILE_END.exec(line);

    // A marker inside a fenced example would generate a bullet list into a code
    // block — served to the agent as if it were code, and parsed as code by the
    // D-1 contamination gate.
    if ((begin || end) && inFence.has(lineNumber)) {
      markerError(topic, lineNumber, "a profile marker inside a fenced block");
    }

    if (open !== null) {
      // Inside a generator-owned region only the marker grammar is read: the
      // authored body is DISCARDED, so nothing in here can hide a stale member
      // list, and refusing on its content would stop `write` mode from healing
      // a hand-edited block — a generator that cannot fix the file it owns.
      //
      // A DECLARATION is not prose, and this is the one place that can see one
      // here: the applier replaces the region body, so by the time
      // `parseTopicCapabilities` reads the topic the marker is already gone. It
      // vanished with no declaration and no refusal — the artifact then serves
      // ungated, which is the failure this leg exists to close, and it was the
      // one hole in an enumeration that refuses every other misplacement with a
      // code. The rule itself is not stated here; `refuseCapabilityMarkerAt`
      // owns it, beside the other placement rules.
      refuseCapabilityMarkerAt(
        true,
        topic,
        lineNumber,
        line,
        CAPABILITY_REFUSAL.MARKER_IN_PROFILE_REGION,
        `inside the generator-owned \`${open}\` block, whose body is discarded and regenerated ` +
          "— the declaration would vanish with the body and the section would serve ungated",
      );
      if (begin) {
        markerError(
          topic,
          lineNumber,
          `\`${begin[1]}\` opens inside the still-open \`${open}\` block`,
        );
      }
      if (end) {
        if (end[1] !== open)
          markerError(topic, lineNumber, `\`${end[1]}\` closes the open \`${open}\` block`);
        out.push(line);
        open = null;
      }
      continue;
    }

    if (begin || end) {
      if (begin) {
        const construct = begin[1];
        if (!blocks.has(construct)) {
          markerError(
            topic,
            lineNumber,
            `\`${construct}\` names no profile row with authored members ` +
              "(the registry is `packages/authoring-surface/src/registry/profile.ts`)",
          );
        }
        const already = placements.get(construct);
        if (already) {
          markerError(
            topic,
            lineNumber,
            `\`${construct}\` is already marked at ${already} — one block per construct, ` +
              "or the corpus carries two answers to one question",
          );
        }
        placements.set(construct, `${topic}:${lineNumber}`);
        out.push(line, ...blocks.get(construct).split("\n"));
        open = construct;
        continue;
      }
      markerError(topic, lineNumber, `\`${end[1]}\` closes a block that never opened`);
    }

    if (COMMENT_SHAPED.test(line)) {
      // Not a near-miss allowance: every comment in a hand-authored topic must
      // BE one of the admitted forms, so there are no exceptions to enumerate.
      // A guard that recognized only well-formed markers would be silently blind
      // to every misspelling of one. Profile markers already `continue`d above,
      // so what reaches here is a capability marker or a refusal.
      const form = classifyCommentLine(line);
      if (form === null || !corpusAdmits(HAND_AUTHORED_CORPUS, form.kind)) {
        // CODED, not a bare throw. This is the refusal a near-miss capability
        // marker takes — `<!--  capability: requires storageEnabled -->` and
        // every other misspelling land here — so it is a load-bearing gate of
        // this leg, and a gate whose only handle is its prose is one a test can
        // only pin by wording (CLAUDE.md, fix-now: no uncoded escapes).
        declError(
          CAPABILITY_REFUSAL.COMMENT_NOT_A_MARKER,
          topic,
          lineNumber,
          "an HTML comment that is not a profile marker or a capability marker — " +
            `the exact forms are ${admittedSpellings(HAND_AUTHORED_CORPUS)}, alone on their line`,
        );
      }
      // WHERE a capability marker may sit is not decided here. This applier owns
      // the profile regions; `parseTopicCapabilities` owns capability markers,
      // and it refuses one in a fence, before a first heading, or twice in a
      // section. Repeating any of that here would be a second definition of one
      // rule, which is the defect #493 filed against this very file.
    }

    out.push(line);
  }

  if (open !== null) {
    markerError(topic, lines.length, `\`${open}\` is never closed`);
  }
  return out.join("\n");
}

/**
 * Apply every placed block across the hand-authored corpus. A marker naming no
 * row refuses in {@link applyOne}; an unmarked profile row is not a guidance
 * obligation. AI-2 retired the broad generated declarations/styling manuals,
 * while the remaining server-operation marker still derives from the profile.
 *
 * @param {Record<string, string>} files  `<topic>.md` → source text
 * @param {Map<string, string>} blocks    construct → block body
 */
export function applyProfileBlocks(files, blocks) {
  // An empty block map cannot validate any marker. `profileBlocks()` guards its
  // own return; keep the same contract on this exported applier.
  if (blocks.size === 0) {
    throw new Error(
      "gen-guidance: applyProfileBlocks was given no blocks — a coverage check over an empty " +
        "population passes while checking nothing",
    );
  }
  const placements = new Map();
  const out = {};
  for (const name of Object.keys(files).sort()) {
    out[name] = applyOne(name, files[name], blocks, placements);
  }
  return { files: out, placements };
}

// ---------------------------------------------------------------------------
// Servability declarations — what a topic or a section REQUIRES of the
// deployment it is served into.
//
// This is the READING half and nothing else. No topic and no section in
// `packages/authoring-surface/guidance` declares a requirement today; the declarations, the generated
// projection contract and the serving boundary are later tasks. What lands here
// is the ability to read a declaration, and — the part that matters while the
// corpus is empty — the guarantee that a declaration the generator cannot read
// REFUSES with a stable code instead of being ignored.
//
// A REQUIREMENT IS A PREDICATE, NOT A FLAG PLUS A SIGN. `InviteMember` is
// servable only under `authEnabled ∧ authSignup = invite`; a `{flag, polarity}`
// schema cannot say that. So the parsed form is a small boolean expression over
// deployment-configuration FIELDS, which compiles directly to a `(config) => boolean`
// predicate over `@karst/app-host/feature-flags`' total `FeatureFlags`.
//
// THE FIELD VOCABULARY IS NOT WRITTEN DOWN HERE. It is read off
// `FEATURE_FLAG_DEFAULTS`, which is that module's own total record of every field
// and its disabled/closed value. A second copy in this script is the failure
// mode the plan names twice ("no new hand-maintained vocabulary anywhere"), and
// it is avoidable: the defaults record already enumerates the fields, and the
// TYPE of each default says which atom shape is legal for it — a boolean field
// is a bare flag, a string field needs a value.
// ---------------------------------------------------------------------------

/**
 * The stable codes this parser refuses with.
 *
 * They are the parser's OWN failure modes, not a second copy of the deployment
 * vocabulary, and they exist so a test pins the reason rather than the prose:
 * a refusal that fires for the wrong reason looks like proof while proving
 * nothing. Not diagnostics-registry codes — nothing here reaches a running
 * daemon, and none is a `KST_` code.
 */
export const CAPABILITY_REFUSAL = Object.freeze({
  FRONTMATTER_DELIMITER: "capability/frontmatter-malformed-delimiter",
  DECLARATION_SERVED: "capability/declaration-shaped-line-served",
  CONTRACT_DECLARATION_MALFORMED: "capability/contract-declaration-malformed",
  CONTRACT_DECLARATION_DUPLICATE: "capability/contract-declaration-duplicate",
  COMMENT_NOT_A_MARKER: "capability/comment-not-a-marker",
  FRONTMATTER_UNTERMINATED: "capability/frontmatter-unterminated",
  FRONTMATTER_EMPTY: "capability/frontmatter-empty",
  FRONTMATTER_LINE: "capability/frontmatter-unparsable-line",
  FRONTMATTER_UNKNOWN_KEY: "capability/frontmatter-unknown-key",
  FRONTMATTER_DUPLICATE_KEY: "capability/frontmatter-duplicate-key",
  MARKER_OUTSIDE_SECTION: "capability/marker-outside-section",
  MARKER_DUPLICATE: "capability/marker-duplicate-section",
  MARKER_IN_FENCE: "capability/marker-in-fence",
  PASSAGE_UNTERMINATED: "capability/passage-unterminated",
  PASSAGE_UNOPENED: "capability/passage-end-without-begin",
  PASSAGE_NESTED: "capability/passage-nested",
  PASSAGE_EMPTY: "capability/passage-empty",
  MARKER_IN_PROFILE_REGION: "capability/marker-in-profile-region",
  EXPRESSION_EMPTY: "capability/expression-empty",
  EXPRESSION_UNPARSABLE: "capability/expression-unparsable",
  EXPRESSION_SYNTAX: "capability/expression-syntax",
  VOCABULARY_UNAVAILABLE: "capability/vocabulary-unavailable",
  UNKNOWN_FIELD: "capability/unknown-field",
  FIELD_TYPE: "capability/field-type-mismatch",
  VALUE_DOMAIN_UNAVAILABLE: "capability/value-domain-unavailable",
  VALUE_NOT_IN_DOMAIN: "capability/value-not-in-domain",
});

/** A refusal that carries its code, so callers and tests match on identity, not wording. */
export class CapabilityDeclarationError extends Error {
  constructor(code, topic, line, why) {
    super(`gen-guidance: ${topic}:${line}: ${why} [${code}]`);
    this.name = "CapabilityDeclarationError";
    this.code = code;
    this.topic = topic;
    this.line = line;
  }
}

function declError(code, topic, line, why) {
  throw new CapabilityDeclarationError(code, topic, line, why);
}

/**
 * WHERE a capability marker may sit — the single owner of that question, and the
 * only place a misplacement refusal is worded.
 *
 * Four wrong places, four codes: inside a fenced example, inside a
 * generator-owned profile region, before the topic's first `## ` heading, and a
 * second one in a section that already declares. They are refused from two
 * different readers — {@link applyOne} is the only one that ever sees a profile
 * region's body, because the applier replaces it before anyone else looks — so
 * the rule lives in one function that both call rather than in each of them,
 * which is the coupled-reader-pair defect #493 filed against this file.
 *
 * A no-op unless `when` holds AND the line really is a capability marker, so a
 * caller may hand it every line without first deciding what the line is.
 */
function refuseCapabilityMarkerAt(when, topic, lineNumber, line, code, why) {
  if (!when) return;
  if (!CAPABILITY_SECTION.test(line)) return;
  declError(code, topic, lineNumber, `a capability marker ${why}`);
}

/** The two declaration keys, in frontmatter and in a section marker alike. */
const DECLARATION_KEYS = Object.freeze(["requires", "unless"]);
/** Operator words. A configuration field may not be spelled as one. */
const EXPRESSION_KEYWORDS = Object.freeze(new Set(["and", "or", "not"]));

/**
 * Tokenize a requirement expression. Deliberately one spelling per token: `and`
 * / `or` / `not` in lower case, `=` for a value test, `(` `)` for grouping. No
 * `&&`, no `∧`, no `!` — a second spelling of an operator is a second grammar,
 * and this file has paid for second definitions of one idea twice already.
 */
function tokenizeRequirement(source, topic, line) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "=") {
      tokens.push({ type: ch, text: ch });
      i++;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(source.slice(i));
    if (!word) {
      declError(
        CAPABILITY_REFUSAL.EXPRESSION_UNPARSABLE,
        topic,
        line,
        `\`${ch}\` is not part of a requirement expression — it reads names, \`=\`, ` +
          "`(`, `)`, `and`, `or`, `not`",
      );
    }
    tokens.push({ type: "word", text: word[0] });
    i += word[0].length;
  }
  return tokens;
}

/**
 * Parse one requirement expression into a predicate tree.
 *
 * ```
 *   expr    := and ( "or" and )*
 *   and     := unary ( "and" unary )*
 *   unary   := "not" unary | primary
 *   primary := "(" expr ")" | NAME | NAME "=" VALUE
 * ```
 *
 * Nodes: `{kind:"flag",field}` · `{kind:"equals",field,value}` ·
 * `{kind:"not",operand}` · `{kind:"and"|"or",operands}`. Field NAMES are not
 * checked here — {@link validateRequirement} does that against the deployment
 * vocabulary, so the grammar carries no vocabulary of its own.
 */
export function parseRequirement(source, topic, line) {
  const tokens = tokenizeRequirement(source, topic, line);
  if (tokens.length === 0) {
    declError(CAPABILITY_REFUSAL.EXPRESSION_EMPTY, topic, line, "an empty requirement expression");
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const fail = (why) => declError(CAPABILITY_REFUSAL.EXPRESSION_SYNTAX, topic, line, why);
  const isWord = (token, text) =>
    token !== undefined && token.type === "word" && token.text === text;

  function parseOr() {
    const operands = [parseAnd()];
    while (isWord(peek(), "or")) {
      pos++;
      operands.push(parseAnd());
    }
    return operands.length === 1 ? operands[0] : { kind: "or", operands };
  }

  function parseAnd() {
    const operands = [parseUnary()];
    while (isWord(peek(), "and")) {
      pos++;
      operands.push(parseUnary());
    }
    return operands.length === 1 ? operands[0] : { kind: "and", operands };
  }

  function parseUnary() {
    if (isWord(peek(), "not")) {
      pos++;
      return { kind: "not", operand: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const token = peek();
    if (token === undefined) fail("the expression ends where a condition was expected");
    if (token.type === "(") {
      pos++;
      const inner = parseOr();
      if (peek() === undefined || peek().type !== ")") fail("a `(` with no matching `)`");
      pos++;
      return inner;
    }
    if (token.type !== "word") fail(`\`${token.text}\` where a condition was expected`);
    if (EXPRESSION_KEYWORDS.has(token.text)) {
      fail(`\`${token.text}\` is an operator, not a deployment configuration field`);
    }
    pos++;
    if (peek() !== undefined && peek().type === "=") {
      pos++;
      const value = peek();
      if (value === undefined || value.type !== "word") {
        fail(`\`${token.text} =\` has no value`);
      }
      if (EXPRESSION_KEYWORDS.has(value.text)) {
        fail(`\`${value.text}\` is an operator, not a value`);
      }
      pos++;
      return { kind: "equals", field: token.text, value: value.text };
    }
    return { kind: "flag", field: token.text };
  }

  const ast = parseOr();
  if (pos !== tokens.length) fail(`\`${tokens[pos].text}\` is left over after the expression`);
  return ast;
}

/**
 * The deployment vocabulary, read from `@karst/app-host/feature-flags` and never
 * transcribed.
 *
 * `FEATURE_FLAG_DEFAULTS` is that module's total record of every flag with its
 * disabled/closed value, so its KEYS are the legal field names and the TYPE of
 * each value says which atom shape that field takes. Nothing is listed here.
 *
 * ABSENT MODULE ⇒ NO VOCABULARY ⇒ EVERY DECLARATION REFUSES. Absence is decided
 * by the file's existence — a total test — rather than by catching
 * `ERR_MODULE_NOT_FOUND`, which would turn a real module defect into a silent
 * "no vocabulary". Anything that goes wrong once the file exists throws.
 */
export async function loadDeploymentVocabulary(modulePath = FEATURE_FLAGS_MODULE) {
  const shown = path.relative(repoRoot, modulePath);
  if (!fs.existsSync(modulePath)) {
    return {
      available: false,
      reason: `\`@karst/app-host/feature-flags\` is not in this tree (${shown} does not exist)`,
    };
  }
  const module = await import(pathToFileURL(modulePath).href);
  const defaults = module.FEATURE_FLAG_DEFAULTS;
  if (defaults === null || typeof defaults !== "object" || Object.keys(defaults).length === 0) {
    throw new Error(
      `gen-guidance: ${shown} exports no non-empty FEATURE_FLAG_DEFAULTS — that record IS the field ` +
        "vocabulary, and an empty one would refuse every declaration as an unknown field, which " +
        "reads like an authoring mistake instead of a broken authority",
    );
  }
  return {
    available: true,
    defaults,
    // Optional TODAY and required the moment a value test is written: see
    // `validateRequirement`. Not a naming convention — one named export.
    domains: module.FEATURE_FLAG_DOMAINS,
    source: shown,
  };
}

/** The vocabulary a tree with no `@karst/app-host/feature-flags` has: none, stated. */
export const NO_DEPLOYMENT_VOCABULARY = Object.freeze({
  available: false,
  reason: "no deployment vocabulary was supplied",
});

/**
 * Check every atom of a parsed requirement against the deployment vocabulary.
 *
 * Three ways a well-formed expression is still wrong, each refused with its own
 * code: an unknown field, a field used with the wrong atom shape, and a value
 * outside its field's domain.
 *
 * THE VALUE-DOMAIN RULE IS THE FAIL-CLOSED ONE. `authSignup = invtie` is
 * grammatical, names a real field, and compiles to a predicate that is false for
 * every configuration — i.e. it silently withholds the section it was written to
 * release. So a value test refuses unless the vocabulary publishes a runtime
 * domain to check it against. `@karst/app-host/feature-flags` does not publish one
 * today (`AuthSignupMode` is a TYPE, erased at runtime), which is stated as an
 * inbound requirement on that package rather than papered over with a list here.
 */
export function validateRequirement(ast, vocabulary, topic, line) {
  switch (ast.kind) {
    case "and":
    case "or":
      for (const operand of ast.operands) validateRequirement(operand, vocabulary, topic, line);
      return ast;
    case "not":
      validateRequirement(ast.operand, vocabulary, topic, line);
      return ast;
    case "flag":
    case "equals":
      break;
    default:
      declError(
        CAPABILITY_REFUSAL.EXPRESSION_SYNTAX,
        topic,
        line,
        `\`${String(ast.kind)}\` is not a requirement node this generator produces`,
      );
  }

  if (!vocabulary.available) {
    declError(
      CAPABILITY_REFUSAL.VOCABULARY_UNAVAILABLE,
      topic,
      line,
      `\`${ast.field}\` cannot be checked: ${vocabulary.reason}. A requirement is only a ` +
        "requirement if something can decide it, so an unvalidatable declaration is refused " +
        "rather than carried",
    );
  }

  const fields = Object.keys(vocabulary.defaults);
  if (!Object.hasOwn(vocabulary.defaults, ast.field)) {
    declError(
      CAPABILITY_REFUSAL.UNKNOWN_FIELD,
      topic,
      line,
      `\`${ast.field}\` is not a deployment configuration field — ${vocabulary.source} ` +
        `declares ${fields.map((f) => `\`${f}\``).join(", ")}`,
    );
  }
  const fallback = vocabulary.defaults[ast.field];

  if (ast.kind === "flag") {
    if (typeof fallback !== "boolean") {
      declError(
        CAPABILITY_REFUSAL.FIELD_TYPE,
        topic,
        line,
        `\`${ast.field}\` is not a boolean flag — write \`${ast.field} = <value>\``,
      );
    }
    return ast;
  }

  if (typeof fallback === "boolean") {
    declError(
      CAPABILITY_REFUSAL.FIELD_TYPE,
      topic,
      line,
      `\`${ast.field}\` is a boolean flag — write \`${ast.field}\` or \`not ${ast.field}\`, ` +
        "not a value test",
    );
  }
  const domain = vocabulary.domains?.[ast.field];
  if (!Array.isArray(domain) || domain.length === 0) {
    declError(
      CAPABILITY_REFUSAL.VALUE_DOMAIN_UNAVAILABLE,
      topic,
      line,
      `${vocabulary.source} publishes no runtime value domain for \`${ast.field}\`, so ` +
        `\`${ast.field} = ${ast.value}\` cannot be checked — a mistyped value would compile to a ` +
        "predicate no configuration satisfies and withhold this text everywhere. Export " +
        "`FEATURE_FLAG_DOMAINS` from `@karst/app-host/feature-flags` with an entry for it",
    );
  }
  if (!domain.includes(ast.value)) {
    declError(
      CAPABILITY_REFUSAL.VALUE_NOT_IN_DOMAIN,
      topic,
      line,
      `\`${ast.value}\` is not a value of \`${ast.field}\` — ` +
        `${vocabulary.source} declares ${domain.map((v) => `\`${v}\``).join(", ")}`,
    );
  }
  return ast;
}

/** Parse and validate one `requires:`/`unless:` entry into a predicate tree. */
function requirementFromEntry(entry, vocabulary, topic) {
  const ast = parseRequirement(entry.value, topic, entry.line);
  validateRequirement(ast, vocabulary, topic, entry.line);
  return entry.key === "unless" ? { kind: "not", operand: ast } : ast;
}

/** Conjoin a topic's or a section's entries: `requires: A` + `unless: B` is `A ∧ ¬B`. */
function conjoin(terms) {
  if (terms.length === 0) return null;
  return terms.length === 1 ? terms[0] : { kind: "and", operands: terms };
}

const FRONTMATTER_DELIMITER = "---";
/**
 * A line that is TRYING to be a frontmatter delimiter: nothing but a run of
 * three-or-more hyphens and horizontal whitespace, optionally behind a BOM.
 *
 * THIS IS THE TRIGGER, AND IT IS DELIBERATELY WIDER THAN THE FORM. Keying the
 * whole feature on `line === "---"` made every near miss — `--- ` with a trailing
 * space, `---\t`, a BOM'd `U+FEFF ---`, `----` — read as ordinary prose: no
 * declaration, no refusal, and the `requires:` line SHIPPED into the served text
 * as visible prose while the artifact served ungated. That is a silent success
 * in this leg's own subject matter, and a heuristic trigger in front of a closed
 * rule is how a guard gets walked around.
 *
 * The rule chosen, stated: a delimiter ATTEMPT that is not exactly `---` is
 * refused, at both ends of the block. The cost is real and accepted — `--- ` and
 * `----` at line 1 are valid CommonMark thematic breaks, so a topic that wanted
 * one there now has to say so differently. It is paid because a leading
 * thematic break is not a thing any current topic does (all open
 * with `# <title>`, measured) while a mistyped declaration is a thing an author
 * will do, and only one of the two failure directions is silent.
 */
const FRONTMATTER_DELIMITER_ATTEMPT = /^﻿?[ \t]*-{3,}[ \t]*$/;

/**
 * A line shaped like a declaration, spelled from {@link DECLARATION_KEYS} so it
 * cannot name a key the parser does not read.
 *
 * ES `\s` covers NBSP, the BOM, the form feed and the ideographic space, so no
 * whitespace spelling is enumerated here — that is the point of leaning on `\s`
 * rather than a hand-written character class.
 *
 * BOUND, stated so the backstop below is not read as more total than it is:
 * `\s` does **not** include ZWSP (U+200B). Measured — `\u200Brequires: A` and
 * `req\u200Buires: A` both fail this test, so a zero-width character leading the
 * line, or sitting inside the key, evades the backstop and the declaration ships
 * as prose. This is deliberately NOT fixed: under the disposable-dogfood
 * trust class (docs/guides/security-finding-triage.md) it is adversarial-spelling tail, and enumerating
 * one more character class is the move that has already failed three times on
 * this rule. It is recorded because the *false absolute* — "total over every
 * spelling" — is the class of claim this leg has repeatedly been bitten by, and
 * a reader who believes it will not add the check when the threat model changes.
 */
const DECLARATION_SHAPED = new RegExp(`^\\s*(?:${DECLARATION_KEYS.join("|")})\\s*:`);

/**
 * A line that READS as a `capability:` declaration — the other spelling, the one
 * a contract source uses (`// capability: requires storageEnabled`) and the one
 * an author pastes into a topic when they mean to gate a passage.
 *
 * THE SYMPTOM, NOT THE OPENER. This is the third time this leg has met the same
 * shape and the second time the answer is the same: {@link
 * FRONTMATTER_DELIMITER_ATTEMPT} was widened twice and walked around twice, and
 * {@link CONTRACT_CAPABILITY} — an exact-match opener — was walked around by one
 * extra space (`//  capability: requires authEnabled`), which parsed as no
 * declaration at all and silently ungated `SignIn`. So the rule keys on what a
 * reader can see: a line that any human would read as a declaration must either
 * BE one, exactly, or refuse.
 *
 * WHAT IT DELIBERATELY DOES NOT MATCH. The bare word `capability` is ordinary
 * English in both corpora — `packages/authoring-surface/guidance/server-operations.md:4` writes "client
 * capability: the …" (a colon and all), and five contract sources write
 * "capability callbacks", "capability seam", "the injected `clipboard.write`
 * capability". So the shape requires the token, a colon, AND a declaration
 * keyword from {@link DECLARATION_KEYS}. Measured 2026-08-02 with
 * `git grep -In "capability[ ]*:[ ]*\(requires\|unless\)"`: six hits under
 * `packages/catalog/src/contracts/`, which are exactly the six declarations, and
 * zero under `packages/authoring-surface/guidance/` and zero in the generated bundle.
 *
 * It also does not match `<!-- capability:begin requires … -->`: after the colon
 * comes `begin`, not a keyword. That form needs no help here — it carries `<!--`,
 * so {@link COMMENT_SHAPED} already refuses every misspelling of it.
 *
 * BOUND, stated for the same reason {@link DECLARATION_SHAPED} states its own:
 * this recognizes a line that still LOOKS like a declaration. A typo inside the
 * word (`capabilty:`) or a ZWSP splitting it evades, exactly as there. What is
 * closed here is the whole-cloth *ordinary author mistake* — wrong comment
 * marker, wrong indentation, extra space, pasted into the wrong file.
 *
 * IT IS A BEST-EFFORT DIAGNOSTIC, NOT A GUARANTEE. In a SERVED topic that
 * distinction barely bites, because {@link pushServed} keys on a symptom in an
 * observable output. In a CONTRACT SOURCE it bites hard, and the answer is not a
 * wider spelling list: the completeness guarantee for contract declarations is
 * the `[capgate census]` block in
 * `packages/authoring-surface/test/capability-gated-serving.test.ts`. Read
 * {@link declarationAttempt}'s contract paragraph before adding a spelling here —
 * six rounds of this leg went into ruling that out.
 */
const CAPABILITY_DECLARATION_SHAPED = new RegExp(
  `\\bcapability\\s*:\\s*(?:${DECLARATION_KEYS.join("|")})\\b`,
);

/**
 * Markup that WRAPS a line rather than being part of it — stripped from both
 * ends before the line is read as a declaration attempt.
 *
 * Not an enumeration of comment syntaxes: it is "characters that are neither a
 * letter, a digit, nor part of the requirement grammar", which covers `//`,
 * `/*`, `*\/`, `#`, `<!--`, `-->`, a leading ` * `, a markdown bullet, a
 * backtick and any Unicode punctuation nobody has thought of. `(`, `)` and `=`
 * are deliberately NOT strippable — they are expression characters, and eating a
 * trailing `)` would turn a parenthesised requirement into an unbalanced one.
 */
const MARKUP_CHAR = "[^\\p{L}\\p{N}()=]";
const LEADING_MARKUP = new RegExp(`^${MARKUP_CHAR}+`, "u");
const TRAILING_MARKUP = new RegExp(`${MARKUP_CHAR}+$`, "u");

/**
 * A line that reads as a servability declaration BECAUSE OF WHAT IT SAYS, not
 * because of how it is spelled — the derived companion to
 * {@link CAPABILITY_DECLARATION_SHAPED}, and the answer to that rule being a
 * fifth token enumeration.
 *
 * WHY A SECOND TRIGGER RATHER THAN A WIDER FIRST ONE. Every rule on this leg so
 * far has keyed on a SPELLING — `---`, `capability`, `requires|unless` — and each
 * one was walked around by a spelling nobody listed. Two reviewers walked around
 * the first spelling rule with `// CAPABILITY: requires authEnabled` (shouty) and
 * `// capability: require authEnabled` (singular), reproduced through the real
 * generator: both exited 0 and silently ungated `SignIn`, dropping the catalog
 * record count from six to five. Those are ordinary author typos, not adversarial
 * tail. Widening the token list a sixth time buys a seventh round.
 *
 * So this rule keys on the one vocabulary the generator DERIVES and OWNS: the
 * deployment configuration fields `@karst/app-host/feature-flags` publishes
 * (`FEATURE_FLAG_DEFAULTS`' keys, {@link loadDeploymentVocabulary}). A line whose
 * tail parses and validates as a requirement over those fields, sitting behind
 * one or two words, is a declaration attempt whatever its opener, its marker word,
 * its colon or its keyword were spelled like. `capability`, `requires` and
 * `unless` appear nowhere in it.
 *
 * THE SHAPE, and why each half is needed:
 *
 *   · THE TAIL PARSES. `parseRequirement` + `validateRequirement` — the
 *     generator's OWN grammar and its own vocabulary check, one grammar with a
 *     second call site, never a second grammar. A tail that does not validate is
 *     prose that happens to name a field.
 *   · ONE OR TWO WORDS BEFORE IT. A declaration always has a keyword slot, and
 *     may have a `capability` marker slot before that. `authEnabled` alone (zero
 *     words) is a TypeScript object key or a fence line, not a declaration;
 *     three-plus words is a sentence.
 *
 * WHAT THIS RULE IS, AND WHAT IT IS NOT — the contract, rewritten in fix round 3
 * after six rounds proved the earlier wording wrong. THIS IS A BEST-EFFORT
 * ERGONOMIC DIAGNOSTIC. It converts common near-miss spellings of a declaration
 * into a coded refusal at the authoring site, which is real value: `// CAPABILITY:
 * requires authEnabled` is a typo, and a typo that names its own repair beats one
 * that evaporates. IT IS NOT A COMPLETENESS GUARANTEE, and no rule of this shape
 * can be one — see the closing paragraph.
 *
 * THE COMPLETENESS GUARANTEE IS THE CENSUS, not this. `[capgate census]` in
 * `packages/authoring-surface/test/capability-gated-serving.test.ts` — "the gated set IS the
 * declaring set", plus the expression coupling beside it — asks a CLOSED,
 * derivable question: is every contract that should declare declaring, and does
 * each emitted tree agree with the text its source carries? That question has an
 * authority (the expected roster, and the declaration text itself), so it is
 * total over every way a declaration can fail to land, INCLUDING every form this
 * rule misses. Every escaping form found in rounds 4–6 was run through the whole
 * gate stack and caught there — three census assertions red apiece before this
 * round, four after, since round 3 added the one that names the file and line.
 *
 * KNOWN AND ACCEPTED ESCAPES, named so nobody has to rediscover them and nobody
 * mistakes them for defects. Multi-word English around a real field is not
 * recognised:
 *
 *   `// requires authEnabled here`
 *   `// this contract requires authEnabled`
 *   `// capability requires authEnabled please`
 *   `// requires authEnabled = true` ← closed in round 3, see below
 *
 * and so is a line that misspells the keyword AND the field together
 * (`// CAPABILITY: requires authEnabld`) — two independent mistakes in one line.
 *
 * DO NOT ADD A SEVENTH PATTERN FOR THESE. That is the ruling this docstring
 * exists to carry, and it is a statement about the PROBLEM, not about effort.
 * Rounds 1–3 keyed on a SYMPTOM in served text — an observable output, where the
 * check never has to guess what the author meant — and they held. Rounds 4–6 all
 * try to classify AUTHOR INTENT in a free-form comment, where there is no output
 * symptom at all, because a contract's declaration never reaches the served text.
 * Intent classification over free-form English is open-ended by construction:
 * every rule draws a line and the next natural spelling sits on the other side of
 * it. Widening the token list produced round 5; deriving from the vocabulary
 * produced round 6. A near-miss spelling that escapes this rule is therefore NOT
 * a defect against it — it is the census's job, and the census already has it.
 *
 * WHAT ROUND 3 DID CHANGE, and why it is not a seventh pattern: the two paths
 * disagreed about one input. `// capability: requires authEnabled = true` refused
 * (`capability/field-type-mismatch`, downstream of the exact reader) while
 * `// requires authEnabled = true` — the identical tail — parsed, failed
 * VALIDATION, and was swallowed to `null`. That is a consistency defect between
 * two readers of one grammar, not a missing spelling, so a tail that parses over
 * a REAL deployment field and then fails validation is now an attempt. It closes
 * `= true` and its siblings (`// requires authSignup`,
 * `// unless storageEnabled = false`, `// requires authSignup = bogus`) as a
 * side effect of the two paths agreeing. It does NOT close the English forms
 * above and is not meant to.
 *
 * ACCEPTED FALSE-POSITIVE RISK, decided rather than discovered. `// if
 * authEnabled` and `// when storageEnabled` DO fire — their tail is a bare real
 * field, which is exactly the shape a declaration has. Measured across
 * `packages/authoring-surface/guidance/*.md` and both contract source directories, 2026-08-02: zero
 * occurrences, so this is future prose, not a live defect. It is accepted on
 * these terms — the cost is a coded refusal at authoring time that says "if the
 * line is genuinely prose about capabilities, reword it", which is a two-second
 * edit, and the alternative (requiring more than a field in the tail) is exactly
 * the intent classification the ruling above forecloses.
 *
 * NO VOCABULARY ⇒ THIS RULE IS INERT, and that is safe for a reason worth
 * writing down rather than assuming: with `@karst/app-host/feature-flags` absent, EVERY
 * legal declaration in the corpus refuses with `capability/vocabulary-unavailable`
 * (see {@link validateRequirement}), so `storage.md`'s frontmatter alone fails
 * generation before any line reaches here. There is no tree in which this rule is
 * off and the generator still produces a bundle.
 *
 * THE FOOTGUN IN THAT, stated because the reasoning above is about the GENERATOR
 * and the parameter is on the API. {@link readContract} and
 * {@link readContractDeclaration} default their `vocabulary` argument to
 * {@link NO_DEPLOYMENT_VOCABULARY}, so a future caller who forgets to pass one
 * gets a reader with this half switched off and no complaint — production `main`
 * loads the vocabulary first, and the default exists for the pure tests that
 * exercise the spelling rule alone. It is not made a hard error because the
 * no-vocabulary reader is a legitimate mode (it still runs
 * {@link CAPABILITY_DECLARATION_SHAPED}); if a second production caller ever
 * appears, pass the vocabulary explicitly and assert it at that call site.
 *
 * @returns {object | null} the parsed requirement tree, or `null` if the line is
 *   not a declaration attempt.
 */
function declarationAttempt(line, vocabulary) {
  if (!vocabulary || vocabulary.available !== true) return null;
  // Cheap pre-filter AND the rule's anchor: no deployment field named, no
  // attempt. Built from the vocabulary, so it widens when that module does.
  const fields = Object.keys(vocabulary.defaults);
  if (!fields.some((field) => new RegExp(`\\b${field}\\b`).test(line))) return null;

  const residue = line.replace(LEADING_MARKUP, "").replace(TRAILING_MARKUP, "");
  const words = [...residue.matchAll(/[A-Za-z_][A-Za-z0-9_-]*/g)];
  // Word 1 is the keyword slot (`requires`); word 2 is the keyword slot when a
  // `capability` marker word takes slot 1. Word 0 is never the expression — see
  // the docstring.
  for (const start of [1, 2]) {
    const word = words[start];
    if (word === undefined) return null;
    let ast;
    try {
      ast = parseRequirement(residue.slice(word.index), "declaration-attempt", 0);
    } catch (error) {
      // A PARSE refusal means "this tail is not a requirement at all" — that is
      // the probe's ANSWER, not a failure, and the next slot gets a turn.
      // Anything else is a real defect and rethrows.
      if (!(error instanceof CapabilityDeclarationError)) throw error;
      continue;
    }
    try {
      return validateRequirement(ast, vocabulary, "declaration-attempt", 0);
    } catch (error) {
      if (!(error instanceof CapabilityDeclarationError)) throw error;
      // A VALIDATION refusal is a different answer from a parse refusal, and
      // treating the two alike is what made this path disagree with the exact
      // one. `// capability: requires authEnabled = true` refuses
      // (`capability/field-type-mismatch`); `// requires authEnabled = true` —
      // the same tail, a different opener — used to parse, fail validation,
      // and be swallowed into `null`, so the contract joined the roster
      // ungated. Two paths, one input, two answers, chosen by nobody.
      //
      // So: a tail that PARSED as a requirement and names a real deployment
      // field, then failed validation, IS an attempt. The field test is what
      // keeps this a consistency fix rather than a spelling hunt — it is the
      // same anchor the rule already stands on, and it is why
      // `// this contract requires authEnabled` stays out (its parsing tail is
      // `requires authEnabled`, whose failure is `requires` being no field at
      // all, not a real field used wrongly).
      if (namesADeploymentField(ast, vocabulary)) return ast;
    }
  }
  return null;
}

/** Whether a parsed requirement names, at any depth, a field the deployment
 *  vocabulary actually publishes. Derived from `FEATURE_FLAG_DEFAULTS` like every
 *  other field question on this leg — never a list kept here. */
function namesADeploymentField(ast, vocabulary) {
  switch (ast.kind) {
    case "and":
    case "or":
      return ast.operands.some((operand) => namesADeploymentField(operand, vocabulary));
    case "not":
      return namesADeploymentField(ast.operand, vocabulary);
    case "flag":
    case "equals":
      return Object.hasOwn(vocabulary.defaults, ast.field);
    default:
      return false;
  }
}

/**
 * The union of the two triggers — a spelling rule and a derived one — and the
 * ONE predicate both chokepoints ask.
 *
 * They catch overlapping but different things, and neither subsumes the other:
 * the spelling rule catches `//  capability: requires notAField` (right keyword,
 * unknown field, so no tail validates); the derived rule catches
 * `// CAPABILITY: requires authEnabled` (real field, unlisted keyword spelling).
 * Exported so a test can ask the same question the generator asks.
 *
 * WHAT THE UNION PROMISES, and it is deliberately less than it once claimed:
 * BEST EFFORT over the near misses an author actually types, not totality over
 * every spelling. Both halves are ergonomic diagnostics — they turn a typo into a
 * coded refusal at the line that has it. Neither is the completeness guarantee.
 * That is the `[capgate census]` block in
 * `packages/authoring-surface/test/capability-gated-serving.test.ts`, which asks the closed
 * question ("is every contract that should declare declaring, and does each tree
 * agree with its source text?") rather than the open one ("did this author mean a
 * declaration?"), and therefore catches the forms these two miss. See
 * {@link declarationAttempt} for the escaping forms, named and accepted, and for
 * why adding a seventh pattern is the wrong move rather than the unfinished one.
 */
export function readsAsDeclaration(line, vocabulary) {
  return CAPABILITY_DECLARATION_SHAPED.test(line) || declarationAttempt(line, vocabulary) !== null;
}

/**
 * THE BACKSTOP, and the reason it exists rather than a wider opener rule.
 *
 * {@link FRONTMATTER_DELIMITER_ATTEMPT} is a trigger, and a trigger is a
 * classifier that can be wrong. It was widened once already, from
 * `line === "---"` to an ASCII-whitespace-and-BOM attempt; a review then walked
 * around the widened version with a double BOM, an NBSP and a form feed, and the
 * `requires:` line shipped into the served text exactly as before. Widening the
 * enumeration a third time buys a fourth round.
 *
 * So this rule keys on the SYMPTOM instead of the opener: after parsing and
 * stripping, no declaration-shaped line may survive into the served text ahead
 * of the topic's first `## ` heading. It is total over every *opener* spelling —
 * ASCII, Unicode, or one nobody has thought of — because whatever the opener
 * looked like, a declaration that failed to parse leaks HERE.
 *
 * That totality is over OPENERS, and it is not totality over everything: the
 * backstop still has to recognise the leaked line, so it inherits
 * {@link DECLARATION_SHAPED}'s own bound (ZWSP — see its docstring). Opener
 * spellings are closed here; key spellings are not.
 *
 * Scoped to the pre-heading region, and skipping fenced lines, because that is
 * where a leak lands and nowhere else: measured over the ten served topics,
 * the pre-heading region holds **zero** declaration-shaped lines, while the
 * corpus as a whole holds one (`seeding.md`, inside an example, below a
 * heading). A whole-file rule would refuse that; this one does not.
 */
function assertNoServedDeclaration(topic, lines, from, inFence) {
  for (let i = from; i < lines.length; i++) {
    if (sectionHeading(lines[i], i + 1, inFence) !== null) return;
    if (inFence.has(i + 1)) continue;
    if (!DECLARATION_SHAPED.test(lines[i])) continue;
    declError(
      CAPABILITY_REFUSAL.DECLARATION_SERVED,
      topic,
      i + 1,
      `${JSON.stringify(lines[i])} reads as a servability declaration and is about to be SERVED ` +
        "as prose, ahead of the topic's first `## ` heading. Either its frontmatter delimiter is " +
        "malformed in some way the delimiter rule did not name — in which case fix the delimiter " +
        "to exactly `---` — or the line is genuine prose, in which case move it below a heading. " +
        "A declaration that is read as prose gates nothing and ships itself to the agent",
    );
  }
}

/** Exactly the delimiter, an attempt at one, or neither. */
function delimiterKind(line) {
  if (line === FRONTMATTER_DELIMITER) return "exact";
  return FRONTMATTER_DELIMITER_ATTEMPT.test(line) ? "attempt" : "none";
}

function refuseDelimiterAttempt(topic, lineNumber, line, where) {
  declError(
    CAPABILITY_REFUSAL.FRONTMATTER_DELIMITER,
    topic,
    lineNumber,
    `${JSON.stringify(line)} is one whitespace character away from a frontmatter ${where} and is ` +
      "not one — the delimiter is exactly `---`, no leading byte-order mark, no trailing space " +
      "or tab, exactly three hyphens. Refused rather than read as prose: a near miss ships the " +
      "declaration into the served text and gates nothing",
  );
}

/**
 * The optional frontmatter block: `---` alone on LINE 1, `<key>: <value>` lines,
 * a closing `---`. Line 1 only, so a horizontal rule anywhere else in a topic is
 * still a horizontal rule and no reader has to guess.
 *
 * Every way of getting it wrong refuses with its own code, including the three
 * that would otherwise pass silently: a near-miss delimiter (see {@link
 * FRONTMATTER_DELIMITER_ATTEMPT}), an unterminated block (which would otherwise
 * eat the topic) and a block that declares nothing (which reads as a declaration
 * made and is one never written — silence is not a disposition).
 */
function parseFrontmatter(topic, lines) {
  const opener = delimiterKind(lines[0] ?? "");
  if (opener === "attempt") refuseDelimiterAttempt(topic, 1, lines[0], "opener");
  if (opener !== "exact") return { entries: [], endLine: 0 };
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    const kind = delimiterKind(lines[i]);
    // Symmetric with the opener: a near-miss CLOSER would run the block on to
    // the next real `---`, or to the end of the file, and the near miss itself
    // would end up served.
    if (kind === "attempt") refuseDelimiterAttempt(topic, i + 1, lines[i], "closer");
    if (kind === "exact") {
      close = i;
      break;
    }
  }
  if (close === -1) {
    declError(
      CAPABILITY_REFUSAL.FRONTMATTER_UNTERMINATED,
      topic,
      1,
      "a frontmatter block opened by `---` on line 1 and never closed by a second `---`",
    );
  }
  const entries = [];
  for (let i = 1; i < close; i++) {
    const raw = lines[i];
    if (raw.trim() === "") continue;
    const parsed = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/.exec(raw);
    if (!parsed) {
      declError(
        CAPABILITY_REFUSAL.FRONTMATTER_LINE,
        topic,
        i + 1,
        "a frontmatter line that is not `<key>: <value>`",
      );
    }
    const key = parsed[1];
    const value = parsed[2].trim();
    if (!DECLARATION_KEYS.includes(key)) {
      declError(
        CAPABILITY_REFUSAL.FRONTMATTER_UNKNOWN_KEY,
        topic,
        i + 1,
        `\`${key}\` is not a topic declaration key — ` +
          `${DECLARATION_KEYS.map((k) => `\`${k}\``).join(" and ")} are the only ones`,
      );
    }
    if (entries.some((entry) => entry.key === key)) {
      declError(
        CAPABILITY_REFUSAL.FRONTMATTER_DUPLICATE_KEY,
        topic,
        i + 1,
        `\`${key}\` is declared twice — one expression per key, combined with \`and\`/\`or\``,
      );
    }
    if (value === "") {
      declError(
        CAPABILITY_REFUSAL.EXPRESSION_EMPTY,
        topic,
        i + 1,
        `\`${key}\` carries no expression`,
      );
    }
    entries.push({ key, value, line: i + 1 });
  }
  if (entries.length === 0) {
    declError(
      CAPABILITY_REFUSAL.FRONTMATTER_EMPTY,
      topic,
      1,
      "a frontmatter block that declares nothing — remove it or state a requirement",
    );
  }
  return { entries, endLine: close + 1 };
}

/**
 * One line's `## ` heading, or `null`. The ONE authority: {@link splitSections}
 * (which decides what MCP serves as a section) and the section-marker reader
 * below both call it, so a marker can never attach to a heading the server does
 * not recognize, or miss one it does.
 *
 * FENCE-AWARE. A column-zero `## …` inside a fenced example is example text, not
 * a heading. Before this, `splitSections` counted one — so a declaration
 * following an example heading attached to a phantom section and gated the wrong
 * unit, silently. Nothing in the corpus triggers it today (0 fence-internal
 * column-zero h2 lines across the authored topics, which is why this is
 * byte-neutral for the bundle), but section markers go into topics that are
 * mostly code examples, so the hazard is one commit away.
 *
 * `inFence` is optional and defaults to "no fences known": passing it is how a
 * caller opts into the fence-aware reading, and every caller in this file does.
 */
function sectionHeading(line, lineNumber = 0, inFence = EMPTY_LINE_SET) {
  if (inFence.has(lineNumber)) return null;
  return /^##\s+(.+?)\s*$/.exec(line)?.[1] ?? null;
}

const EMPTY_LINE_SET = Object.freeze(new Set());

/**
 * Read one topic's servability declarations and return the text as it will be
 * SERVED — frontmatter and section markers removed.
 *
 * Applied uniformly to every authored topic.
 *
 * @param {string} topic  the topic name, for refusals
 * @param {string} markdown  the topic as it sits in `packages/authoring-surface/guidance` (blocks applied)
 * @param {{available: boolean}} vocabulary  from {@link loadDeploymentVocabulary}
 * @returns {{requirement: object|null, sections: object[], text: string}}
 */
export function parseTopicCapabilities(topic, markdown, vocabulary = NO_DEPLOYMENT_VOCABULARY) {
  const lines = markdown.split("\n");
  const inFence = fencedLines(topic, markdown);
  const { entries, endLine } = parseFrontmatter(topic, lines);
  // Runs whether or not a block parsed: the leak this catches happens precisely
  // when the delimiter rule did NOT fire, so gating it on that rule's verdict
  // would put the backstop behind the trigger it exists to survive.
  assertNoServedDeclaration(topic, lines, endLine, inFence);
  const requirement = conjoin(
    entries.map((entry) => requirementFromEntry(entry, vocabulary, topic)),
  );

  const declared = [];
  const passages = [];
  const served = [];
  /**
   * THE SECOND BACKSTOP, sibling of {@link assertNoServedDeclaration} and the
   * same move against the other spelling.
   *
   * Every legal declaration is `continue`d before it can reach here — frontmatter
   * lines are skipped by the loop bound, section markers and passage delimiters
   * are stripped above. So a `capability:`-shaped line arriving at this function
   * has already failed to be read as a declaration by every reader that exists,
   * and is about to be SERVED to the agent as prose. A driver reproduced exactly
   * that: `// capability: requires storageEnabled` pasted under a heading in
   * `ops.md` generated cleanly, shipped verbatim in the served text, and created
   * no section requirement — neither honoured nor refused, and taught to the
   * agent as a meaningless line.
   *
   * TOTAL OVER PLACEMENT, on purpose: fenced or not, above or below a heading,
   * hand-authored or generated. The narrower scope
   * {@link assertNoServedDeclaration} uses is bought by a measurement (the
   * pre-heading region holds zero declaration-shaped lines while the corpus holds
   * one); this spelling has zero hits anywhere in `packages/authoring-surface/guidance`, so no scope
   * carve-out is paid for and none is taken. The cost, stated: a topic that ever
   * wants to TEACH the declaration syntax by quoting it must widen this rule
   * deliberately, rather than discover it works.
   */
  const pushServed = (line, lineNumber) => {
    if (readsAsDeclaration(line, vocabulary)) {
      declError(
        CAPABILITY_REFUSAL.DECLARATION_SERVED,
        topic,
        lineNumber,
        `${JSON.stringify(line)} reads as a servability declaration and is about to be SERVED ` +
          "as prose. Every legal declaration is stripped before this point, so this one was read " +
          "by nothing: it gates no text and ships itself to the agent. A section requirement is " +
          "`<!-- capability: requires <expression> -->` on its own line under a `## ` heading, a " +
          "topic-wide one is `---` frontmatter, and a catalog contract declares in its own " +
          "source file — a `// capability: …` line in a topic belongs to none of the three",
      );
    }
    served.push(line);
  };
  let heading = null;
  let current = null;
  /** The open passage, or `null`. A passage spans lines, not sections. */
  let passage = null;

  for (let i = endLine; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;

    // Heading tracking runs FIRST and unconditionally, so a passage that spans a
    // `## ` boundary cannot leave the section reader looking at a stale heading.
    // No marker line is ever a heading, so hoisting this costs nothing.
    const found = sectionHeading(line, lineNumber, inFence);
    if (found !== null) {
      heading = found;
      current = null;
    }

    const passageEnd = CAPABILITY_PASSAGE_END.exec(line);
    if (passageEnd !== null) {
      if (passage === null) {
        declError(
          CAPABILITY_REFUSAL.PASSAGE_UNOPENED,
          topic,
          lineNumber,
          "a `<!-- capability:end -->` that closes no open passage — the delimiter is stripped " +
            "either way, so an unpaired one silently removes a line and gates nothing",
        );
      }
      if (passage.lines.length === 0) {
        declError(
          CAPABILITY_REFUSAL.PASSAGE_EMPTY,
          topic,
          lineNumber,
          `a passage opened at line ${passage.line} that wraps no text — an empty passage reads ` +
            "as a declaration and withholds nothing, which is indistinguishable from a working " +
            "one until somebody checks what it covers",
        );
      }
      passages.push({
        line: passage.line,
        requirement: passage.requirement,
        text: passage.lines.join("\n"),
      });
      passage = null;
      // Stripped: a delimiter left in the served text is markup the agent reads.
      continue;
    }

    const passageBegin = CAPABILITY_PASSAGE_BEGIN.exec(line);
    if (passageBegin !== null) {
      if (passage !== null) {
        declError(
          CAPABILITY_REFUSAL.PASSAGE_NESTED,
          topic,
          lineNumber,
          `a passage inside the one opened at line ${passage.line} — two requirements over one ` +
            "run of text, and no stated rule for combining them; write one passage with `and`",
        );
      }
      passage = {
        line: lineNumber,
        requirement: requirementFromEntry(
          { key: passageBegin[1], value: passageBegin[2].trim(), line: lineNumber },
          vocabulary,
          topic,
        ),
        lines: [],
      };
      continue;
    }

    if (passage !== null) {
      // Inside a passage the line is still SERVED — the projection decides
      // whether a given deployment sees it. Recording it here is what lets the
      // serving boundary remove exactly these lines and nothing adjacent.
      refuseCapabilityMarkerAt(
        true,
        topic,
        lineNumber,
        line,
        CAPABILITY_REFUSAL.MARKER_DUPLICATE,
        `inside the passage opened at line ${passage.line} — a section tag and a passage ` +
          "delimiter answer the same question over overlapping text, and nothing states which " +
          "wins",
      );
      passage.lines.push(line);
      pushServed(line, lineNumber);
      continue;
    }

    const marker = CAPABILITY_SECTION.exec(line);
    if (marker !== null) {
      refuseCapabilityMarkerAt(
        inFence.has(lineNumber),
        topic,
        lineNumber,
        line,
        CAPABILITY_REFUSAL.MARKER_IN_FENCE,
        "inside a fenced block — inside a fence it is example text the agent reads, and the " +
          "generator would read it as a declaration; the two disagree about what is served",
      );
      refuseCapabilityMarkerAt(
        heading === null,
        topic,
        lineNumber,
        line,
        CAPABILITY_REFUSAL.MARKER_OUTSIDE_SECTION,
        "before the topic's first `## ` heading — it would belong to no served section; a " +
          "topic-wide requirement is frontmatter",
      );
      refuseCapabilityMarkerAt(
        current !== null,
        topic,
        lineNumber,
        line,
        CAPABILITY_REFUSAL.MARKER_DUPLICATE,
        `in section \`${heading}\`, which already declares a requirement at line ` +
          `${current?.line} — one declaration per section, combined with \`and\`/\`or\`, or the ` +
          "section carries two answers to one question",
      );
      current = {
        heading,
        line: lineNumber,
        requirement: requirementFromEntry(
          { key: marker[1], value: marker[2].trim(), line: lineNumber },
          vocabulary,
          topic,
        ),
      };
      declared.push(current);
      // Stripped: a marker left in the served text is markup the agent reads.
      continue;
    }

    pushServed(line, lineNumber);
  }

  if (passage !== null) {
    declError(
      CAPABILITY_REFUSAL.PASSAGE_UNTERMINATED,
      topic,
      passage.line,
      "a passage that is never closed — it would swallow the rest of the topic, so the " +
        "requirement written for two lines would silently govern two hundred",
    );
  }

  // A frontmatter block is conventionally followed by a blank line. Dropping the
  // block alone would serve a topic that starts with one.
  while (endLine > 0 && served.length > 0 && served[0].trim() === "") served.shift();

  return { requirement, sections: declared, passages, text: served.join("\n") };
}

/**
 * Read every effective source. Returns the served text per topic plus the
 * declarations, so `main()` hashes and renders exactly what is served.
 */
export function parseCorpusCapabilities(files, vocabulary = NO_DEPLOYMENT_VOCABULARY) {
  const text = {};
  const declarations = {};
  for (const name of Object.keys(files).sort()) {
    const parsed = parseTopicCapabilities(name.slice(0, -3), files[name], vocabulary);
    text[name] = parsed.text;
    declarations[name] = {
      requirement: parsed.requirement,
      sections: parsed.sections,
      passages: parsed.passages,
    };
  }
  return { text, declarations };
}

/** `<n> topic + <m> section + <p> passage declaration(s) over <k> topics` — the
 *  population, stated, with every unit the projection has. A census that counted
 *  only the units it happened to know about is how a corpus claim gets narrower
 *  than the corpus. */
function declarationCensus(declarations, records) {
  const names = Object.keys(declarations);
  const topics = names.filter((name) => declarations[name].requirement !== null).length;
  const sections = names.reduce((n, name) => n + declarations[name].sections.length, 0);
  const passages = names.reduce((n, name) => n + declarations[name].passages.length, 0);
  const codes = records.diagnostics.size;
  return (
    `${topics} topic + ${sections} section + ${passages} passage declaration(s) over ` +
    `${names.length} topics · ${codes} diagnostic code record(s)`
  );
}

/**
 * THE PROJECTION CONTRACT — every servability declaration in the corpus, in one
 * generated record, keyed the way a serving boundary reads it.
 *
 * It is a MAP, not a filter. Nothing here decides what a given deployment sees;
 * it says what each artifact REQUIRES, and the runtime serving boundary
 * evaluates those requirements against one `FeatureFlags`. The
 * split matters: a generated filter would bake one posture into the corpus, and
 * baking a posture into the corpus is the exact defect this leg exists to
 * remove.
 *
 * FOUR UNITS, because the corpus has four kinds of gated artifact and no fewer:
 *
 *   · `topics`   — a whole topic (`storage` requires the storage lane).
 *   · `sections` — one `## ` heading inside a topic.
 *   · `passages` — a run of lines, gated as a unit. `seeding`'s two auth-off
 *     passages are the reason this unit exists: one lives inside a fenced
 *     example and the other is the tail of a bullet whose head is posture-
 *     neutral, so neither is expressible at section granularity. `text` is the
 *     exact newline-joined run of SERVED lines — removing a passage means
 *     removing those lines, not deleting a substring wherever it occurs.
 *   · `codes`    — one diagnostic code, from its diagnostic registry row's
 *     `requires`.
 *
 * Requirements are PREDICATE TREES over `FeatureFlags`, already
 * validated field-by-field and value-by-value against the vocabulary
 * `@karst/app-host/feature-flags` publishes. A tree, not a `{flag, polarity}` pair,
 * because `InviteMember` requires `authEnabled and authSignup = invite` and no
 * flag-plus-sign schema can say that.
 */
export function buildServingContract(declarations, records, vocabulary) {
  const topics = {};
  const sections = {};
  const passages = [];
  for (const name of Object.keys(declarations).sort()) {
    const topic = name.slice(0, -3);
    const declaration = declarations[name];
    if (declaration.requirement !== null) topics[topic] = declaration.requirement;
    for (const section of declaration.sections) {
      (sections[topic] ??= {})[section.heading] = section.requirement;
    }
    for (const passage of declaration.passages) {
      passages.push({ topic, requires: passage.requirement, text: passage.text });
    }
  }

  const codes = {};
  for (const [code, entry] of [...records.diagnostics].sort(([a], [b]) => (a < b ? -1 : 1))) {
    codes[code] = requirementFromEntry(
      { key: entry.key, value: entry.value, line: 0 },
      vocabulary,
      `packages/authoring-surface/src/registry/diagnostics.ts ${code} requires`,
    );
  }

  return { topics, sections, passages, codes };
}

// ---------------------------------------------------------------------------
// Bundle assembly.
// ---------------------------------------------------------------------------

/**
 * The servability requirement of every diagnostic code that carries one, read off the
 * diagnostic registry, the one authority for the code space. The expression is in `requires`
 * polarity, so it re-enters the shared grammar as a `requires:` entry and is parsed and
 * validated by the same code path every other declaration takes.
 */
async function diagnosticCapabilities() {
  const declared = new Map();
  for (const row of await registryRows()) {
    if (row.requires === null) continue;
    declared.set(row.code, {
      key: "requires",
      value: row.requires,
      source: "registry/diagnostics.ts",
    });
  }
  return declared;
}

/** Split a topic's markdown into heading-scoped sections. A section starts at an
 *  h2 (`## <heading>`) and runs to the next h2 (or EOF); content before the first
 *  h2 (the `# title` intro) belongs to no section. Matches the prefix-match
 *  serving contract (`getGuidance`). */
function splitSections(md) {
  const sections = [];
  let cur = null;
  // `fenceSpans`, not `fencedLines`: this splitter must not throw on malformed
  // input — `assertStrictServedTopic` calls it to REPORT exactly that, and
  // `parseTopicCapabilities` has already refused it a stage earlier on every
  // path that leads to a written artifact. On malformed text the shared parser
  // yields no spans, so the splitter degrades to the pre-fence-aware reading
  // rather than to nothing.
  const inFence = fenceSpans(md);
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // The same reader the section-marker parser uses — see `sectionHeading`.
    const heading = sectionHeading(line, i + 1, inFence);
    if (heading !== null) {
      if (cur) sections.push(cur);
      cur = { heading, lines: [line] };
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  if (cur) sections.push(cur);
  return sections.map((s) => ({ heading: s.heading, text: s.lines.join("\n") }));
}

/**
 * Enforce the served corpus's lexical fence contract over both representations
 * exposed by MCP: the full topic text and every heading-scoped section. The
 * location is part of the refusal so an author never has to reverse-map a
 * generated bundle offset to the topic and section that needs repair.
 */
function assertStrictServedTopic(topic, text, sections = splitSections(text)) {
  const surfaces = [
    { topic, section: "text", text },
    ...sections.map((section) => ({
      topic,
      section: `sections[${JSON.stringify(section.heading)}]`,
      text: section.text,
    })),
  ];
  assertStrictGuidanceSurfaces(surfaces, "gen-guidance");
}

/**
 * Every tool and diagnostic a topic names exists (`model-text-names.mjs`): each snake_case word of
 * its prose (outside fences, and in a code span only when the span is that one word) is a tool, and
 * every `KST_` code name, fenced or not, is a registry code. Refuses with the file and line.
 */
export function checkGuidanceNames(files, authorities = readNameAuthorities()) {
  for (const [file, markdown] of Object.entries(files)) {
    const fenced = fenceSpans(markdown);
    markdown.split("\n").forEach((line, index) => {
      const number = index + 1;
      const [problem] = nameProblems(line, fenced.has(number) ? [] : proseNames(line), authorities);
      if (problem !== undefined) markerError(file, number, problem);
    });
  }
}

/** The hand-authored topics as they sit on disk, before block substitution.
 *  `overlays` (a live-path → staged-path map, empty by default) redirects a
 *  topic's read from its live `packages/authoring-surface/guidance/<name>.md` to a staged file. */
function handWrittenOnDisk(overlays = EMPTY_OVERLAYS, consumed = new Set()) {
  const files = {};
  for (const name of HAND_WRITTEN) {
    const live = path.join(SRC_DIR, `${name}.md`);
    files[`${name}.md`] = fs.readFileSync(overlaidInput(live, overlays, consumed), "utf8");
  }
  return files;
}

/** blake3 of the sorted SERVED topic texts → `b3:<hex>`. Each file is
 *  hashed as `utf8(name) 0x00 bytes 0x00` in filename-sorted order, so a rename
 *  or a content edit both move the version.
 *
 *  SERVED, not on-disk. This used to say "the sorted `packages/authoring-surface/guidance/*` sources" and
 *  the two were the same bytes; they are not any more. `main()` hashes the text
 *  AFTER `parseCorpusCapabilities` has removed frontmatter and section markers,
 *  so the version identifies what an agent is actually handed. Two consequences
 *  worth stating rather than discovering: a profile-block edit still moves it
 *  (blocks are served), and adding or changing a servability DECLARATION does
 *  NOT — the served bytes are unchanged and only the projection differs, which
 *  is what the served-projection digest is for, and is why the
 *  conformance suite can say the corpus `version` never moves with posture. */
async function bundleVersion(files) {
  const hasher = jsCanonicalHasher();
  hasher.init();
  const enc = new TextEncoder();
  for (const name of Object.keys(files).sort()) {
    hasher.update(enc.encode(name));
    hasher.update(new Uint8Array([0]));
    hasher.update(enc.encode(files[name]));
    hasher.update(new Uint8Array([0]));
  }
  return formatCanonicalId("b3:", hasher.digest());
}

/** One topic's `GUIDANCE` record: its whole served `text` and its heading-scoped sections. */
function renderTopic(name, text, indent) {
  const secLits = splitSections(text)
    .map(
      (s) =>
        `${indent}  { heading: ${JSON.stringify(s.heading)}, text: ${JSON.stringify(s.text)} },`,
    )
    .join("\n");
  return (
    `${indent}${JSON.stringify(name)}: {\n` +
    `${indent}  text: ${JSON.stringify(text)},\n` +
    `${indent}  sections: [\n${secLits}\n${indent}  ],\n` +
    `${indent}},`
  );
}

/**
 * `INSTRUCTION_SET_GUIDANCE`: each valid combination of options by key, `default` first. One whose
 * options change no guidance is the default's object; one with changes lists its changed topics
 * over `GUIDANCE`, and its contract when that differs from the default's.
 */
function renderInstructionSetGuidance(defaults, variants) {
  const renderSet = (set, indent) => {
    const changed = Object.keys(set.files)
      .sort()
      .filter((name) => set.files[name] !== defaults.files[name]);
    const contract =
      JSON.stringify(set.contract) === JSON.stringify(defaults.contract)
        ? "SERVING_CONTRACT"
        : JSON.stringify(set.contract, null, 2).replaceAll("\n", `\n${indent}`);
    return [
      `${indent}version: ${JSON.stringify(set.version)},`,
      `${indent}topics: {`,
      `${indent}  ...GUIDANCE,`,
      ...changed.map((name) => renderTopic(name.slice(0, -3), set.files[name], `${indent}  `)),
      `${indent}},`,
      `${indent}contract: ${contract},`,
      ...renderPhotoTools(set, indent),
    ].join("\n");
  };
  const renderPhotoTools = ({ photoTools }, indent) =>
    photoTools === undefined
      ? []
      : [`${indent}photoTools: {`, renderSet(photoTools, `${indent}  `), `${indent}},`];
  const entries = variants.map(([id, set]) =>
    set === null
      ? `  ${JSON.stringify(id)}: DEFAULT_GUIDANCE_SET,`
      : [`  ${JSON.stringify(id)}: {`, renderSet(set, "    "), "  },"].join("\n"),
  );
  return `
/** One instruction set's guidance: its served topics, their version and its projection contract. */
export interface GuidanceSet {
  readonly version: string;
  readonly topics: Readonly<Record<string, GuidanceTopic>>;
  readonly contract: ServingContract;
  /** What a conversation with the photo tools is served instead; absent when that is the same. */
  readonly photoTools?: GuidanceSet;
}

const DEFAULT_GUIDANCE_SET: GuidanceSet = {
  version: GUIDANCE_VERSION,
  topics: GUIDANCE,
  contract: SERVING_CONTRACT,
${renderPhotoTools(defaults, "  ")
  .map((line) => `${line}\n`)
  .join("")}};

/**
 * Each valid combination of instruction options' guidance, by the key \`INSTRUCTION_SETS\` has
 * (\`prompt-fragments.gen.ts\`): \`default\`, then each combination. One whose options have no
 * \`guidance/\` files has the default's.
 */
export const INSTRUCTION_SET_GUIDANCE: Readonly<Record<string, GuidanceSet>> = {
${entries.join("\n")}
};
`;
}

function renderBundle({ files, version, contract, photoTools }, variants = []) {
  const topics = HAND_WRITTEN.slice().sort();
  // Transcribed, not re-decided: the `GUIDANCE_VERSION` prose now says SERVED
  // text rather than `packages/authoring-surface/guidance/*` sources (both places), and the `GUIDANCE`
  // docstring states the SERVED topic count, agreeing with the header three
  // lines above it. Applying them rewrites `packages/authoring-surface/src/guidance.gen.ts`,
  // which is why they waited.
  const header = `/**
 * GENERATED — DO NOT EDIT. Source: packages/authoring-surface/guidance/*.md.
 *   Regenerate:  node scripts/gen-guidance.mjs
 *   Check drift: node scripts/gen-guidance.mjs --check   (CI cmp discipline, #21a)
 *
 * The version-matched guidance bundle v0: ${topics.length} topics, each carrying its whole
 * \`text\` plus heading-scoped \`sections\`. \`GUIDANCE_VERSION\` is the
 * blake3 of the sorted SERVED topic texts — declarations are stripped
 * before hashing, so a declaration does not move it; karstd serves it
 * alongside the bundle so an agent can version-match its steer.
 *
 * \`SERVING_CONTRACT\` is the projection contract: what each
 * artifact REQUIRES of a deployment, never what any deployment sees. Nothing in
 * this file is filtered — the runtime serving boundary evaluates the contract
 * against one \`FeatureFlags\` and decides.
 */

/** One section of a topic: a heading (the match key) and its text slice. */
export interface GuidanceSection {
  readonly heading: string;
  readonly text: string;
}

/** One bundle topic: the full text plus its heading-scoped sections. */
export interface GuidanceTopic {
  readonly text: string;
  readonly sections: readonly GuidanceSection[];
}

/** The bundle version — blake3 of the sorted SERVED topic texts;
 *  declarations are stripped before hashing, so a declaration does not move it. */
export const GUIDANCE_VERSION = ${JSON.stringify(version)};

/** The generated served bundle. */
export const GUIDANCE: Readonly<Record<string, GuidanceTopic>> = {
`;
  const body = topics.map((name) => renderTopic(name, files[`${name}.md`], "  ")).join("\n");
  return `${header}${body}\n};\n${renderContract(contract)}${renderInstructionSetGuidance({ files, contract, photoTools }, variants)}`;
}

/**
 * The projection contract, as TypeScript.
 *
 * Serialized with `JSON.stringify` and a stable key order (built sorted in
 * {@link buildServingContract}) so the artifact is byte-reproducible and the
 * `--check` gate means what it says.
 */
function renderContract(contract) {
  return `
/** One condition over a resolved \`FeatureFlags\`. A TREE, not a
 *  \`{flag, polarity}\` pair: \`InviteMember\` requires
 *  \`authEnabled and authSignup = invite\`, which a flag plus a sign cannot say. */
export type CapabilityRequirement =
  | { readonly kind: "flag"; readonly field: string }
  | { readonly kind: "equals"; readonly field: string; readonly value: string }
  | { readonly kind: "not"; readonly operand: CapabilityRequirement }
  | { readonly kind: "and"; readonly operands: readonly CapabilityRequirement[] }
  | { readonly kind: "or"; readonly operands: readonly CapabilityRequirement[] };

/** A run of served lines gated as a unit. \`text\` is the exact newline-joined run —
 *  withholding a passage means removing THOSE LINES from the topic's text, not
 *  deleting the substring wherever else it may occur. */
export interface CapabilityPassage {
  readonly topic: string;
  readonly requires: CapabilityRequirement;
  readonly text: string;
}

/**
 * THE PROJECTION CONTRACT — what each artifact requires of a deployment.
 *
 * A MAP, NOT A FILTER. Nothing in this file is withheld: \`GUIDANCE\` carries every
 * topic and every heading, including the ones a given posture must not teach.
 * The runtime serving boundary evaluates these requirements against one resolved
 * \`FeatureFlags\` and decides per deployment. Generating a
 * filtered corpus instead would bake one posture into the bytes every deployment
 * receives — the defect this contract replaces.
 *
 * Field names and values were validated at generation against the runtime
 * vocabulary \`@karst/app-host/feature-flags\` publishes (\`FEATURE_FLAG_DEFAULTS\` for the
 * field set, \`FEATURE_FLAG_DOMAINS\` for the values), so an unknown field or
 * a value outside its domain cannot reach this file: it refuses the generator
 * instead of silently withholding an artifact forever.
 */
export interface ServingContract {
  /** Topic name → requirement for the whole topic. */
  readonly topics: Readonly<Record<string, CapabilityRequirement>>;
  /** Topic name → \`## \` heading → requirement for that section. */
  readonly sections: Readonly<Record<string, Readonly<Record<string, CapabilityRequirement>>>>;
  /** Sub-section runs of text, gated as units. */
  readonly passages: readonly CapabilityPassage[];
  /** Diagnostic code → requirement for TEACHING that row. Admission is untouched. */
  readonly codes: Readonly<Record<string, CapabilityRequirement>>;
}

export const SERVING_CONTRACT: ServingContract = ${JSON.stringify(contract, null, 2)};
`;
}

const PHOTO_TOOLS_RUN =
  /^<!-- photo-tools:begin -->\n([^]*?)^<!-- photo-tools:else -->\n([^]*?)^<!-- photo-tools:end -->\n/gmu;

/**
 * `sources` as a conversation with the photo tools (`held`) or without them reads it. Refuses a
 * marker outside a run, and a photo tool's name in the text of a conversation without them.
 */
export function photoToolsCorpus(sources, held) {
  return Object.fromEntries(
    Object.entries(sources).map(([name, markdown]) => {
      const text = markdown.replace(PHOTO_TOOLS_RUN, (_run, withTools, without) =>
        held ? withTools : without,
      );
      // A marker left over would serve both texts; one kept inside a run is a run opened twice.
      const left = text.split("\n").findIndex((line) => line.includes("photo-tools:"));
      if (left !== -1)
        throw new Error(
          `gen-guidance: ${name}: line ${left + 1} of the resolved text holds a photo-tools marker; a run is begin, else and end, each alone on its line`,
        );
      const named = held
        ? -1
        : text.split("\n").findIndex((line) => /\bphoto_(?:search|use)\b/u.test(line));
      if (named !== -1)
        throw new Error(
          `gen-guidance: ${name}: line ${named + 1} of the text served to a conversation without the photo tools names one; put it between <!-- photo-tools:begin --> and <!-- photo-tools:else -->, and the text for every other conversation between that and <!-- photo-tools:end -->`,
        );
      return [name, text];
    }),
  );
}

/**
 * Serve `sources` for conversations without the photo tools, and, when a topic differs with them,
 * also as `photoTools` ({@link photoToolsCorpus}).
 */
async function serveCorpus(sources, vocabulary, records) {
  const plain = photoToolsCorpus(sources, false);
  const photo = photoToolsCorpus(sources, true);
  const served = await serveText(plain, vocabulary, records);
  if (Object.keys(plain).every((name) => plain[name] === photo[name])) return served;
  const { files, version, contract } = await serveText(photo, vocabulary, records);
  return { ...served, photoTools: { files, version, contract } };
}

/**
 * Serve a corpus (topic file → text, profile blocks applied): read every declaration and serve the
 * text WITHOUT it. Frontmatter, section markers and passage delimiters are the generator's inputs,
 * not the agent's guidance. The strict fence contract, the version and the rendered bundle run on
 * the served text, so what is hashed is what is read, and a declaration edit moves the projection
 * contract without moving the version (conformance case 11).
 */
async function serveText(sources, vocabulary, records) {
  const { text: files, declarations } = parseCorpusCapabilities(sources, vocabulary);
  for (const [name, text] of Object.entries(files)) {
    assertStrictServedTopic(name.slice(0, -3), text);
  }
  const version = await bundleVersion(files);
  const contract = buildServingContract(declarations, records, vocabulary);
  return { files, declarations, version, contract };
}

/**
 * Each valid combination of the instruction options of `variantsDir` (`instruction-options.mjs`), by
 * key: `changed`, the key of its options that change guidance, and `changes`, their
 * `guidance/<topic>.md` files in option order. Refuses two options outside a shared group that change
 * one `## ` section of a topic.
 */
function combinationGuidanceChanges(variantsDir) {
  const ids = fs.existsSync(variantsDir)
    ? fs
        .readdirSync(variantsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
  const options = ids.map((id) => {
    const directory = path.join(variantsDir, id);
    const prompt = path.join(directory, "prompt.md");
    const file = path.relative(repoRoot, prompt).split(path.sep).join("/");
    const lines = fs.existsSync(prompt) ? fs.readFileSync(prompt, "utf8").split("\n") : [];
    const close = lines.indexOf("-->");
    const grouped = close === -1 ? null : optionGroupLine(file, lines, close + 1);
    return {
      id,
      file,
      ...(grouped === null ? {} : { group: grouped.group, groupLine: grouped.line }),
      guidance: readVariantGuidance(directory, HAND_WRITTEN, repoRoot),
    };
  });
  checkOptionGroups(
    options,
    readOptionGroups(variantsDir, repoRoot),
    path.relative(repoRoot, path.join(variantsDir, OPTION_GROUPS_FILE)).split(path.sep).join("/"),
  );
  for (const topic of HAND_WRITTEN)
    checkOptionConflicts(
      options.flatMap(({ id, group, guidance }) =>
        guidance
          .filter((change) => change.topic === topic)
          .map((change) => ({
            id,
            group,
            file: change.file,
            changes: guidanceChangeTargets(topic, change.markdown),
          })),
      ),
      (name) => `guidance section ${name}`,
    );
  const byId = new Map(options.map((option) => [option.id, option]));
  return optionCombinations(options).map((selection) => {
    const changing = selection.filter((id) => byId.get(id).guidance.length > 0);
    return [
      combinationKey(selection),
      {
        changed: combinationKey(changing),
        changes: changing.flatMap((id) => byId.get(id).guidance),
      },
    ];
  });
}

/** What a variant's guidance is compiled against: the default corpus and the pipeline's inputs. */
async function defaultGuidanceContext() {
  const blocks = await profileBlocks();
  return {
    applied: applyProfileBlocks(handWrittenOnDisk(), blocks).files,
    blocks,
    vocabulary: await loadDeploymentVocabulary(),
    records: { diagnostics: await diagnosticCapabilities() },
  };
}

/**
 * One variant's guidance: the default corpus with each of `changes` (`{ topic, file, markdown }`,
 * from `readVariantGuidance`) applied and served through the default pipeline, `{ files, version,
 * contract, photoTools? }`; null without changes, so the variant has the default's. The variant text is held to
 * the default name checks with its own file and line. `context` is the default corpus and the
 * pipeline's inputs; it is read from the checkout when absent.
 */
export async function compileVariantGuidance(changes, context) {
  if (changes.length === 0) return null;
  const { applied, blocks, vocabulary, records } = context ?? (await defaultGuidanceContext());
  const sources = { ...applied };
  for (const change of changes) {
    checkGuidanceNames({ [change.file]: change.markdown });
    photoToolsCorpus({ [change.file]: change.markdown }, false); // refuses naming the variant's file
    const name = `${change.topic}.md`;
    sources[name] = applyGuidanceVariant(change.topic, sources[name], change.markdown, change.file);
  }
  const merged = applyProfileBlocks(sources, blocks).files;
  const { declarations: _declarations, ...set } = await serveCorpus(merged, vocabulary, records);
  return set;
}

/**
 * The guidance of the variant directory `directory` (a `prompts/variants/<id>/`, or a test
 * fixture's) as the runtime reads an `INSTRUCTION_SET_GUIDANCE` entry: `{ version, topics,
 * contract, photoTools? }`, every topic with its text and sections. Null when it has no guidance changes.
 */
export async function variantGuidanceSet(directory) {
  const set = await compileVariantGuidance(readVariantGuidance(directory, HAND_WRITTEN, repoRoot));
  const runtimeSet = ({ files, version, contract, photoTools }) => {
    const topics = {};
    for (const name of Object.keys(files).sort()) {
      topics[name.slice(0, -3)] = { text: files[name], sections: splitSections(files[name]) };
    }
    return {
      version,
      topics,
      contract,
      ...(photoTools === undefined ? {} : { photoTools: runtimeSet(photoTools) }),
    };
  };
  return set === null ? null : runtimeSet(set);
}

// ---------------------------------------------------------------------------
// Modes.
// ---------------------------------------------------------------------------

/**
 * Render the complete served bundle without CLI output or filesystem writes.
 * Reads are explicit inputs to this build tool; all generated/applied/served
 * intermediates are returned so callers can inspect one render rather than
 * reconstructing private stages. `main()` is only the write/check/print shell.
 */
export async function renderFullGuidanceBundle({
  overlays = EMPTY_OVERLAYS,
  variantsDir = VARIANTS_DIR,
} = {}) {
  if (!(overlays instanceof Map))
    throw new Error("renderFullGuidanceBundle overlays must be a Map");
  const consumed = new Set();
  // FIRST, because the declaration readers need it. The deployment field
  // vocabulary is what makes `readsAsDeclaration` derived rather than a token
  // list, and a contract source is read for its declaration during generation —
  // so the vocabulary has to exist before the roster is walked, not just before
  // the corpus is parsed.
  const vocabulary = await loadDeploymentVocabulary();
  const records = { diagnostics: await diagnosticCapabilities() };
  const onDisk = handWrittenOnDisk(overlays, consumed);
  const blocks = await profileBlocks();
  const { files: applied } = applyProfileBlocks(onDisk, blocks);
  checkGuidanceNames(applied);
  const served = await serveCorpus(applied, vocabulary, records);
  const { files, declarations, version, contract } = served;
  const context = { applied, blocks, vocabulary, records };
  const variants = [];
  // Combinations whose options with guidance changes are the same compile once.
  const compiled = new Map();
  for (const [key, { changed, changes }] of combinationGuidanceChanges(variantsDir)) {
    if (!compiled.has(changed)) compiled.set(changed, compileVariantGuidance(changes, context));
    variants.push([key, await compiled.get(changed)]);
  }
  const rendered = renderBundle(served, variants);
  assertAllOverlaysConsumed(overlays, consumed);
  return {
    rendered,
    version,
    files,
    declarations,
    contract,
    applied,
    records,
    onDisk,
  };
}

async function main() {
  const { overlays, outputRoot } = parseOverlayArgs(process.argv.slice(2));
  const outPath = rerootedOutput(OUT, outputRoot);
  const srcDirOut = rerootedOutput(SRC_DIR, outputRoot);
  const mode = process.argv.includes("--check")
    ? "check"
    : process.argv.includes("--print-version")
      ? "print-version"
      : "write";
  const { rendered, version, declarations, applied, records, onDisk } =
    await renderFullGuidanceBundle({ overlays });

  if (mode === "print-version") {
    process.stdout.write(`${version}\n`);
    return;
  }

  if (mode === "check") {
    let stale = false;
    for (const name of HAND_WRITTEN) {
      if (onDisk[`${name}.md`] !== applied[`${name}.md`]) {
        console.error(
          `packages/authoring-surface/guidance/${name}.md has a stale profile block — run: node scripts/gen-guidance.mjs`,
        );
        stale = true;
      }
    }
    const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : null;
    if (existing !== rendered) {
      console.error(
        `${path.relative(repoRoot, outPath)} is stale — run: node scripts/gen-guidance.mjs`,
      );
      stale = true;
    }
    if (stale) process.exit(1);
    console.log(
      `guidance bundle up to date (${HAND_WRITTEN.slice().length} topics, ` +
        `${declarationCensus(declarations, records)}, ${version})`,
    );
    return;
  }

  let rewritten = 0;
  for (const name of HAND_WRITTEN) {
    if (onDisk[`${name}.md`] === applied[`${name}.md`]) continue;
    const p = path.join(srcDirOut, `${name}.md`);
    writeFileIfChanged(p, applied[`${name}.md`]);
    rewritten++;
  }
  const wroteBundle = writeFileIfChanged(outPath, rendered);
  console.log(
    `${wroteBundle ? "wrote" : "unchanged"} ${outPath}` +
      ` + ${rewritten} refreshed profile block(s)` +
      ` · ${declarationCensus(declarations, records)} (${version})`,
  );
}

// Run only when invoked directly (never on import from catalog parser tests —
// same discipline as scripts/catalog-drift.mjs).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
