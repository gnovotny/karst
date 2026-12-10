#!/usr/bin/env node
/**
 * gen-guidance self-test — the WIRING proof for the profile member blocks.
 *
 * `packages/authoring-surface/test/profile-guidance-blocks.test.ts` proves the mechanism:
 * every marker defect refuses, coverage is enumerated from the registry, a
 * block's bullets are its row's members. All of that is pure — it calls
 * `applyProfileBlocks` directly and touches no file.
 *
 * What no pure test can show is that `main()` actually CONSUMES the applier. A
 * correct mechanism nothing calls is the failure these checks exist to remove,
 * so they mutate the real corpus, run the real script, and restore.
 *
 * They live HERE rather than in the vitest suite deliberately. This lane may
 * run its own files in parallel, but it is a separate process from vitest —
 * and `guidance-bundle.test.ts`, `guidance-freeze` and `guidance-served-bundle`
 * all read this same corpus. A mutation window of a few hundred milliseconds
 * inside a parallel *vitest* run is an intermittent red that belongs to no
 * diff, which is the most expensive kind.
 *
 * In CI the two lanes are separate jobs with separate checkouts, so they cannot
 * see each other's filesystem at all. Locally, do not run `pnpm test:scripts`
 * and `pnpm test` at the same time.
 *
 * SECOND FAMILY, SAME REASON — the servability-declaration parser (plan
 * `capability-gated-skill-serving.md`). Its pure cases could live in
 * vitest, but its WIRING proof cannot: that a malformed declaration makes
 * `--check` exit 1 is only observable by mutating the real corpus and running
 * the real script, which is this lane's whole purpose. Both halves are kept
 * together so nobody has to discover that half the family is somewhere else.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  HAND_WRITTEN,
  CAPABILITY_REFUSAL,
  CapabilityDeclarationError,
  GENERATED_BLOCKS,
  NO_DEPLOYMENT_VOCABULARY,
  applyProfileBlocks,
  checkGuidanceNames,
  compileVariantGuidance,
  loadDeploymentVocabulary,
  photoToolsCorpus,
  parseCorpusCapabilities,
  parseRequirement,
  parseTopicCapabilities,
  readContract,
  readContractDeclaration,
  renderFullGuidanceBundle,
  validateRequirement,
} from "./gen-guidance.mjs";
import { readVariantGuidance } from "./guidance-variant.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(SCRIPT_DIR, "..");
const TOPIC = join(REPO, "packages", "authoring-surface", "guidance", "server-operations.md");
const GUIDANCE_OUT = join(REPO, "packages", "authoring-surface", "src", "guidance.gen.ts");
const GENERATOR_COMPILE_CACHE = mkdtempSync(join(tmpdir(), "gen-guidance-node-cache-"));
process.on("exit", () => rmSync(GENERATOR_COMPILE_CACHE, { recursive: true, force: true }));

function check() {
  const result = spawnSync(process.execPath, [join(SCRIPT_DIR, "gen-guidance.mjs"), "--check"], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, NODE_COMPILE_CACHE: GENERATOR_COMPILE_CACHE },
  });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** How many corpus mutations ran — counted, so the summary cannot overstate it. */
let corpusMutations = 0;

/** Mutate the corpus, run `--check`, and restore whatever happens. */
function underMutation(original, mutated, assertion) {
  corpusMutations++;
  try {
    writeFileSync(TOPIC, mutated);
    assertion(check());
  } finally {
    writeFileSync(TOPIC, original);
  }
  assert.equal(readFileSync(TOPIC, "utf8"), original, "the corpus was not restored byte-for-byte");
}

const original = readFileSync(TOPIC, "utf8");
// Use a retained profile-owned block for the generator wiring proof. Native
// Solid actions are resolved-import guidance rather than an authored profile
// member, so their retired marker is not a valid mutation target.
const BEGIN = "<!-- profile:begin InlineServerCallableDecl -->";
assert.ok(
  original.includes(BEGIN),
  "server-operations.md carries the `InlineServerCallableDecl` marker",
);

// The retired ContractDef topic stays absent while the selected Solid
// knowledge and its classified runtime membership remain non-vacuous.
const baselineBundle = await renderFullGuidanceBundle();
{
  const { knowledge } = await import(
    pathToFileURL(join(REPO, "packages/catalog/src/solid-roster/knowledge.gen.ts"))
  );
  assert.equal(baselineBundle.files["catalog.md"], undefined);
  assert.ok(
    knowledge.runtime.components.length > 0,
    "selected catalog component membership must be non-empty",
  );
  assert.ok(knowledge.entries.length > 0, "selected catalog knowledge must be non-empty");
  const entryIds = new Set(knowledge.entries.map((entry) => entry.id));
  for (const row of [...knowledge.runtime.components, ...knowledge.runtime.utilities]) {
    assert.ok(
      entryIds.has(row.guidanceEntry),
      `${row.exportName} must have selected catalog guidance`,
    );
  }
}

// The parser reads the exported contract's own top-level `children` field, not
// an earlier unrelated object with the same property shape. It follows the
// imported binding rather than recognizing FormField or copying its roster.
// Mutating a private leaf moves both fields, and an aliased named import resolves
// to the exported binding. A literal contract remains an independent control for
// the pre-existing syntax.
{
  const scratch = mkdtempSync(join(tmpdir(), "gen-guidance-children-slot-"));
  const leaf = join(scratch, "shared-slot.ts");
  const contract = join(scratch, "fixture.ts");
  const contractSource = (importLine, children) => `${importLine}
export const SameNameDecoy = {
  name: "Fixture",
  children: { kind: "inline", components: ["SameNameDecoy"] },
};

const unrelatedMetadata = {
  children: { kind: "inline", components: ["Decoy"] },
};

export const Fixture = {
  name: "Fixture",
  tier: "assembled",
  props: z.object({ className: z.optional(z.string()) }),
  events: {},
  methods: [],
  references: [],
  requiredProps: [],
  surfaced: [],
  children: ${children},
};
`;
  try {
    writeFileSync(
      leaf,
      'export const SHARED_SLOT = { components: ["Alpha", "Beta"], arity: "exactly-one" };\n',
    );
    writeFileSync(
      contract,
      contractSource(
        'import { SHARED_SLOT as LOCAL_SLOT } from "./shared-slot";',
        '{ kind: "nodes", ...LOCAL_SLOT }',
      ),
    );
    const importedSlot = readContract(contract).children;
    assert.notDeepEqual(
      importedSlot,
      { kind: "inline", components: ["SameNameDecoy"] },
      "an exported decoy with the contract's name value must not displace its binding",
    );
    assert.deepEqual(importedSlot, {
      kind: "nodes",
      components: ["Alpha", "Beta"],
      arity: "exactly-one",
    });

    writeFileSync(leaf, 'export const SHARED_SLOT = { components: ["Gamma"] };\n');
    assert.deepEqual(
      readContract(contract).children,
      { kind: "nodes", components: ["Gamma"] },
      "the imported leaf, not a generator-side roster, owns the parsed contract",
    );

    writeFileSync(contract, contractSource("", '{ kind: "inline", components: ["Literal"] }'));
    assert.deepEqual(readContract(contract).children, {
      kind: "inline",
      components: ["Literal"],
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Button keeps its direct `props.safeParse` on the same fence
// as generic admission. The guidance generator must recognize that exact schema
// constructor without accepting arbitrary call expressions as prop authority.
{
  const scratch = mkdtempSync(join(tmpdir(), "gen-guidance-contract-object-"));
  const contract = join(scratch, "fixture.ts");
  const source = (props) => `export const Fixture = {
  name: "Fixture",
  tier: "assembled",
  props: ${props},
  events: {},
  requiredProps: [],
};
`;
  try {
    writeFileSync(
      contract,
      source(
        'contractObject({ className: z.optional(z.string()), variant: z.optional(z.enum(["a", "b"])) })',
      ),
    );
    assert.deepEqual(readContract(contract).props, [
      { key: "className", optional: true, type: "string" },
      { key: "variant", optional: true, type: '"a" | "b"' },
    ]);

    writeFileSync(contract, source("z.object({ className: z.optional(z.string()) })"));
    assert.deepEqual(readContract(contract).props, [
      { key: "className", optional: true, type: "string" },
    ]);

    writeFileSync(contract, source("notASchema({ className: z.optional(z.string()) })"));
    assert.throws(() => readContract(contract), /no props schema found/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Baseline: the committed corpus is fresh. Without this a mutation that changed
// nothing would still "pass" both cases below.
assert.equal(check().status, 0, "the committed corpus must be fresh before mutating it");

// #672 · the programmatic seam renders the complete bundle without CLI write/
// stdout behavior. The committed generated file is an independent artifact:
// this equality goes red if the seam skips any stage that the CLI applies.
{
  const before = readFileSync(GUIDANCE_OUT, "utf8");
  const result = baselineBundle;
  assert.equal(
    result.rendered,
    before,
    "the full-bundle seam diverges from the committed artifact",
  );
  assert.equal(
    readFileSync(GUIDANCE_OUT, "utf8"),
    before,
    "renderFullGuidanceBundle wrote its output",
  );
  assert.equal(Object.keys(result.files).length, HAND_WRITTEN.length);
  assert.ok(result.version.startsWith("b3:"));
}

// A consumed overlay changes the in-memory render; a typo on the left-hand live
// path refuses instead of silently rendering from the live input.
{
  const scratch = mkdtempSync(join(tmpdir(), "gen-guidance-render-seam-"));
  try {
    const staged = join(scratch, "solid.md");
    const live = join(REPO, "packages", "authoring-surface", "guidance", "solid.md");
    const marker = "PROGRAMMATIC OVERLAY MARKER";
    writeFileSync(staged, `${readFileSync(live, "utf8")}\n${marker}\n`);
    const rendered = await renderFullGuidanceBundle({ overlays: new Map([[live, staged]]) });
    assert.match(rendered.rendered, new RegExp(marker));

    await assert.rejects(
      renderFullGuidanceBundle({
        overlays: new Map([
          [join(REPO, "packages", "authoring-surface", "guidance", "soild.md"), staged],
        ]),
      }),
      /overlay.*soild\.md.*was not consumed/i,
    );

    const cli = spawnSync(
      process.execPath,
      [
        join(SCRIPT_DIR, "gen-guidance.mjs"),
        "--overlay",
        `packages/authoring-surface/guidance/soild.md=${staged}`,
        "--output-root",
        join(scratch, "out"),
      ],
      {
        cwd: REPO,
        encoding: "utf8",
        env: { ...process.env, NODE_COMPILE_CACHE: GENERATOR_COMPILE_CACHE },
      },
    );
    assert.equal(cli.status, 1, "an unused CLI overlay left side must refuse");
    assert.match(`${cli.stdout ?? ""}${cli.stderr ?? ""}`, /overlay.*soild\.md.*was not consumed/i);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// 1 · DRIFT — a block edited away from its row. This is the `#468` defect
//  itself: guidance reinstating `run(...)`, which retired and the
//     gate refuses with KST_SERVER_FUNCTION_INVALID.
underMutation(
  original,
  original.replace(BEGIN, `${BEGIN}\n- \`run(...)\` — reinstated by hand`),
  ({ status, output }) => {
    assert.equal(status, 1, "a hand-edited block must make `--check` exit 1");
    assert.match(output, /packages\/authoring-surface\/guidance\/server-operations\.md/);
    assert.match(output, /stale profile block/);
  },
);

// ───────────────────────────────────────────────────────────────────────────
// Servability declarations — the READING half.
//
// What is proved here is that the generator can read a declaration, that it
// strips it from the text the agent is served, and that a declaration it cannot
// read REFUSES with a stable code instead of being ignored.
// ───────────────────────────────────────────────────────────────────────────

/**
 * A vocabulary INJECTED, not read from the tree. `@karst/app-host/feature-flags` is a
 * sibling task's package and is not in every tree that runs this lane; more to
 * the point, what is under test is the parser's behaviour given a vocabulary,
 * not the contents of one. The real module is exercised by
 * `loadDeploymentVocabulary` below, on its two escapes.
 */
const VOCABULARY = {
  available: true,
  defaults: { authEnabled: false, storageEnabled: false, authSignup: "invite" },
  domains: { authSignup: ["open", "invite"] },
  source: "test-vocabulary",
};

function requirement(source) {
  const ast = parseRequirement(source, "t", 1);
  validateRequirement(ast, VOCABULARY, "t", 1);
  return ast;
}

/** Parse a retained declaration-parser fixture without restoring catalog serving. */
function contractTree(name, declaration) {
  if (declaration === null) return undefined;
  const tree = parseRequirement(declaration.value, name, 0);
  validateRequirement(tree, VOCABULARY, name, 0);
  return declaration.key === "unless" ? { kind: "not", operand: tree } : tree;
}

/**
 * Refuses with THIS code — not merely "throws".
 *
 * DUCK-TYPED, NOT `instanceof`, and the reason is the whole point of the
 * mutation gate at the bottom of this file. A mutant is a separate module
 * instance with its own `CapabilityDeclarationError` class object, so
 * `thrown instanceof CapabilityDeclarationError` is FALSE for every refusal a
 * mutant throws. With the `instanceof` check in place, a mutation that SURVIVED
 * — the guard still firing, the refusal still correct — failed this assertion
 * anyway, and the gate scored it "caught". Seven probes carried that hole, which
 * is the same overclaim the gate exists to prevent, one level down.
 *
 * An error that is neither absent nor refusal-shaped is RE-THROWN rather than
 * asserted away: an unrelated crash is not evidence either way, and the gate
 * reads a raw throw as "the mutant broke in an unrelated way" instead of
 * silently counting it as a catch.
 */
function refusesWith(code, fn, what) {
  let thrown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, `${what}: nothing was thrown`);
  if (thrown.name !== "CapabilityDeclarationError" || typeof thrown.code !== "string") {
    throw thrown;
  }
  assert.equal(thrown.code, code, `${what}: ${thrown.message}`);
  return thrown;
}

// The duck check keys on the class's own `name`; pin the coupling so a rename
// cannot quietly turn every refusal into an unrelated crash.
assert.equal(
  new CapabilityDeclarationError("capability/x", "t", 1, "why").name,
  "CapabilityDeclarationError",
  "`refusesWith` recognizes a refusal by this name",
);

// 3 · A REQUIREMENT IS A PREDICATE. The shape has to express the one real
//     requirement a `{flag, polarity}` schema cannot: `AUTH_ENABLED ∧
//     signup = invite`, which is why requirements are predicate trees.
assert.deepEqual(requirement("storageEnabled"), { kind: "flag", field: "storageEnabled" });
assert.deepEqual(requirement("not storageEnabled"), {
  kind: "not",
  operand: { kind: "flag", field: "storageEnabled" },
});
assert.deepEqual(requirement("authEnabled and authSignup = invite"), {
  kind: "and",
  operands: [
    { kind: "flag", field: "authEnabled" },
    { kind: "equals", field: "authSignup", value: "invite" },
  ],
});
assert.deepEqual(requirement("(storageEnabled or authEnabled) and not authEnabled"), {
  kind: "and",
  operands: [
    {
      kind: "or",
      operands: [
        { kind: "flag", field: "storageEnabled" },
        { kind: "flag", field: "authEnabled" },
      ],
    },
    { kind: "not", operand: { kind: "flag", field: "authEnabled" } },
  ],
});

// 4 · The vocabulary is the deployment's, not this parser's. Every way of naming
//     something the deployment does not have refuses on its own account.
refusesWith(CAPABILITY_REFUSAL.UNKNOWN_FIELD, () => requirement("blobsEnabled"), "unknown field");
refusesWith(
  CAPABILITY_REFUSAL.FIELD_TYPE,
  () => requirement("storageEnabled = yes"),
  "a value test on a boolean flag",
);
refusesWith(
  CAPABILITY_REFUSAL.FIELD_TYPE,
  () => requirement("authSignup"),
  "a bare flag on a valued field",
);
// The fail-closed one. `authSignup = invtie` is grammatical and names a real
// field; as a predicate it is false for every configuration, so it would
// silently WITHHOLD the text it was written to release.
refusesWith(
  CAPABILITY_REFUSAL.VALUE_NOT_IN_DOMAIN,
  () => requirement("authSignup = invtie"),
  "a value outside its field's domain",
);
refusesWith(
  CAPABILITY_REFUSAL.VALUE_DOMAIN_UNAVAILABLE,
  () =>
    validateRequirement(
      parseRequirement("authSignup = invite", "t", 1),
      { ...VOCABULARY, domains: undefined },
      "t",
      1,
    ),
  "a value test the vocabulary publishes no domain for",
);
// No vocabulary at all ⇒ nothing can decide the requirement ⇒ it is refused,
// never carried. This is the state of a tree without `@karst/app-host/feature-flags`.
refusesWith(
  CAPABILITY_REFUSAL.VOCABULARY_UNAVAILABLE,
  () =>
    validateRequirement(
      parseRequirement("storageEnabled", "t", 1),
      NO_DEPLOYMENT_VOCABULARY,
      "t",
      1,
    ),
  "a declaration with no vocabulary to check it against",
);

// 5 · Grammar defects refuse where they are, rather than parsing to something
//     smaller than what was written.
refusesWith(CAPABILITY_REFUSAL.EXPRESSION_EMPTY, () => requirement("   "), "an empty expression");
refusesWith(
  CAPABILITY_REFUSAL.EXPRESSION_UNPARSABLE,
  () => requirement("storageEnabled && authEnabled"),
  "a second spelling of `and`",
);
refusesWith(
  CAPABILITY_REFUSAL.EXPRESSION_SYNTAX,
  () => requirement("(storageEnabled and authEnabled"),
  "an unclosed group",
);
refusesWith(
  CAPABILITY_REFUSAL.EXPRESSION_SYNTAX,
  () => requirement("storageEnabled authEnabled"),
  "two conditions with no operator between them",
);
refusesWith(
  CAPABILITY_REFUSAL.EXPRESSION_SYNTAX,
  () => requirement("and storageEnabled"),
  "an operator where a condition belongs",
);

// 6 · Frontmatter is READ and STRIPPED. What the agent is served must not carry
//     the generator's own inputs.
{
  const source = "---\nrequires: storageEnabled\n---\n\n# t\n\n## S\n\nbody\n";
  const parsed = parseTopicCapabilities("t", source, VOCABULARY);
  assert.deepEqual(parsed.requirement, { kind: "flag", field: "storageEnabled" });
  assert.equal(parsed.text, "# t\n\n## S\n\nbody\n");
  assert.equal(parsed.sections.length, 0);
}
{
  // `unless: X` is `not X` — ONE normalized form downstream, two spellings for
  // the author, so nothing has to handle a polarity flag beside a predicate.
  const parsed = parseTopicCapabilities("t", "---\nunless: authEnabled\n---\n# t\n", VOCABULARY);
  assert.deepEqual(parsed.requirement, {
    kind: "not",
    operand: { kind: "flag", field: "authEnabled" },
  });
}
{
  // Both keys conjoin: `A ∧ ¬B`. Neither key is a special case of the other.
  const parsed = parseTopicCapabilities(
    "t",
    "---\nrequires: authEnabled\nunless: storageEnabled\n---\n# t\n",
    VOCABULARY,
  );
  assert.equal(parsed.requirement.kind, "and");
  assert.equal(parsed.requirement.operands.length, 2);
}
// A topic with no frontmatter is untouched — the corpus as it stands today.
{
  const source = "# t\n\n## S\n\nbody\n";
  assert.equal(parseTopicCapabilities("t", source, VOCABULARY).text, source);
  assert.equal(parseTopicCapabilities("t", source, VOCABULARY).requirement, null);
}
// A `---` that is not on line 1 is a horizontal rule and stays one.
{
  const source = "# t\n\n---\n\n## S\n";
  assert.equal(parseTopicCapabilities("t", source, VOCABULARY).text, source);
}
refusesWith(
  CAPABILITY_REFUSAL.FRONTMATTER_UNTERMINATED,
  () => parseTopicCapabilities("t", "---\nrequires: storageEnabled\n# t\n", VOCABULARY),
  "frontmatter with no closing delimiter",
);
refusesWith(
  CAPABILITY_REFUSAL.FRONTMATTER_EMPTY,
  () => parseTopicCapabilities("t", "---\n---\n# t\n", VOCABULARY),
  "frontmatter that declares nothing",
);
refusesWith(
  CAPABILITY_REFUSAL.FRONTMATTER_UNKNOWN_KEY,
  () => parseTopicCapabilities("t", "---\nneeds: storageEnabled\n---\n# t\n", VOCABULARY),
  "a frontmatter key that is not a declaration",
);
refusesWith(
  CAPABILITY_REFUSAL.FRONTMATTER_DUPLICATE_KEY,
  () =>
    parseTopicCapabilities(
      "t",
      "---\nrequires: authEnabled\nrequires: storageEnabled\n---\n# t\n",
      VOCABULARY,
    ),
  "one key declared twice",
);
refusesWith(
  CAPABILITY_REFUSAL.FRONTMATTER_LINE,
  () => parseTopicCapabilities("t", "---\njust some text\n---\n# t\n", VOCABULARY),
  "a frontmatter line that is not `key: value`",
);

// 6b · A NEAR-MISS DELIMITER REFUSES. Fix round 1, item 1 — the merge blocker.
//      Keying the feature on `line === "---"` made every near miss read as
//      prose: no declaration, no refusal, and `requires: …` SHIPPED into the
//      served text while the artifact served ungated. Silent success in this
//      leg's own subject matter. Both ends of the block, because a near-miss
//      closer runs the block on to the next real `---` or to EOF.
for (const [label, opener] of [
  ["a trailing space", "--- "],
  ["a byte-order mark", "﻿---"],
  ["a trailing tab", "---\t"],
  ["four hyphens", "----"],
  ["a leading space", " ---"],
]) {
  const source = `${opener}\nrequires: storageEnabled\n---\n\n# t\n\n## S\n`;
  const thrown = refusesWith(
    CAPABILITY_REFUSAL.FRONTMATTER_DELIMITER,
    () => parseTopicCapabilities("t", source, VOCABULARY),
    `an opener with ${label}`,
  );
  assert.equal(thrown.line, 1, "the refusal points at the opener");
}
refusesWith(
  CAPABILITY_REFUSAL.FRONTMATTER_DELIMITER,
  () => parseTopicCapabilities("t", "---\nrequires: storageEnabled\n--- \n# t\n", VOCABULARY),
  "a closer with a trailing space",
);
// The discriminating half: the exact delimiter still parses, and a `---` that is
// not on line 1 is still a horizontal rule. Without these the rule above could
// be passing by refusing everything.
assert.deepEqual(
  parseTopicCapabilities("t", "---\nrequires: storageEnabled\n---\n# t\n", VOCABULARY).requirement,
  { kind: "flag", field: "storageEnabled" },
);
// Both thematic-break spellings below line 1, pinned side by side: the exact
// `---` and the `----` the opener rule refuses at line 1. The CommonMark cost
// of the opener rule was accepted deliberately, and it is bounded to line 1 —
// this is what keeps that bound honest.
for (const rule of ["---", "----", "--- ", "  ---"]) {
  const source = `# t\n\n${rule}\n\n## S\n`;
  assert.equal(
    parseTopicCapabilities("t", source, VOCABULARY).text,
    source,
    `a \`${rule}\` thematic break below line 1 is untouched by the opener rule`,
  );
}

// 6c · THE BACKSTOP. Fix round 2, item 2 — the opener rule is a trigger, and a
//      trigger is a classifier that can be wrong. It was widened once already
//      and then walked around with a double BOM, an NBSP and a form feed, which
//      shipped `requires:` into the served text exactly as before. Widening the
//      enumeration a third time buys a fourth round, so this rule keys on the
//      SYMPTOM: no declaration-shaped line may survive into the served text
//      ahead of the topic's first heading, whatever the opener looked like.
for (const [label, opener] of [
  ["a double byte-order mark", "﻿﻿---"],
  ["a non-breaking space", " ---"],
  ["a form feed", "\f---"],
  ["an en-quad", " ---"],
  ["a line separator plus dashes", " ---"],
  ["no opener at all", "requires-ish preamble"],
]) {
  const source = `${opener}\nrequires: storageEnabled\n---\n\n# t\n\n## S\n`;
  let thrown = null;
  try {
    parseTopicCapabilities("t", source, VOCABULARY);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, `${label}: shipped silently`);
  // Either rule may claim it — what must never happen is that NEITHER does and
  // the declaration is served as prose. Naming both codes here rather than one
  // is the point: the backstop exists because the specific rule's trigger is
  // not, and cannot be, complete.
  assert.ok(
    [CAPABILITY_REFUSAL.FRONTMATTER_DELIMITER, CAPABILITY_REFUSAL.DECLARATION_SERVED].includes(
      thrown.code,
    ),
    `${label}: refused with ${thrown.code}`,
  );
}
// At least one of those must reach the BACKSTOP specifically, or this block is
// only re-testing the delimiter rule under new spellings.
refusesWith(
  CAPABILITY_REFUSAL.DECLARATION_SERVED,
  () =>
    parseTopicCapabilities("t", "﻿﻿---\nrequires: storageEnabled\n---\n\n# t\n\n## S\n", VOCABULARY),
  "a double-BOM opener reaches the backstop",
);
// The discriminating half. The backstop must not refuse the corpus it guards:
// a declaration-shaped line BELOW a heading is prose (`seeding.md` has exactly
// one, inside an example), and a correctly-declared topic strips its own block
// before the backstop can see it.
assert.ok(
  parseTopicCapabilities(
    "t",
    "# t\n\n## S\n\n```yaml\nrequires: canSeed,\n```\n\nrequires: prose below a heading\n",
    VOCABULARY,
  ).text.includes("requires: canSeed,"),
  "a declaration-shaped line below the first heading is prose",
);
assert.equal(
  parseTopicCapabilities("t", "---\nrequires: storageEnabled\n---\n# t\n", VOCABULARY).text,
  "# t\n",
  "a well-formed declaration is stripped before the backstop looks",
);

// 6d · THE SAME MOVE AGAINST THE OTHER SPELLING. `CONTRACT_CAPABILITY` was an
//      exact-match opener over a whole file, so a near miss parsed as no
//      declaration at all. Two reproductions, both run through the real
//      generator by the driver:
//
//        (a) `//  capability: requires authEnabled` on `sign-in.ts` — one extra
//            space — exited 0, wrote a bundle with `SignIn` ungated, and dropped
//            the record count from 6 to 5 with nothing checking it. The same
//            mistype on `attachment.ts` REFUSED, because `blobSurfaced` derives
//            a demand from the `./content-ref` import. That asymmetry — a
//            structural rule on the blob side and nothing on the auth side — is
//            what these cases close.
//        (b) `// capability: requires storageEnabled` pasted under a heading in
//            `ops.md` exited 0, shipped the line verbatim in the served text, and
//            created no requirement: taught to the agent as a meaningless line.
{
  const CONTRACT = (line) => `${line}\nimport * as z from "zod/mini";\n`;
  // TOTAL OVER OPENERS, which is the whole reason this keys on the symptom. Each
  // of these is a thing an author does by accident; not one is an adversarial
  // spelling.
  for (const [label, line] of [
    ["one extra space after `//`", "//  capability: requires authEnabled"],
    ["no space after `//`", "//capability: requires authEnabled"],
    ["an indented comment", "  // capability: requires authEnabled"],
    ["no space after the colon", "// capability:requires authEnabled"],
    ["a space BEFORE the colon", "// capability : requires authEnabled"],
    ["a block comment", "/* capability: requires authEnabled */"],
    ["a markdown/shell comment marker", "# capability: requires authEnabled"],
  ]) {
    refusesWith(
      CAPABILITY_REFUSAL.CONTRACT_DECLARATION_MALFORMED,
      () => readContractDeclaration("sign-in.ts", CONTRACT(line)),
      `a contract declaration with ${label}`,
    );
  }
  // A SECOND declaration is two answers to one question, and `exec` read only
  // the first — so the second used to vanish rather than refuse.
  refusesWith(
    CAPABILITY_REFUSAL.CONTRACT_DECLARATION_DUPLICATE,
    () =>
      readContractDeclaration(
        "sign-in.ts",
        "// capability: requires authEnabled\n// capability: requires storageEnabled\n",
      ),
    "a second contract declaration",
  );
  // THE DISCRIMINATING HALF — mutation-proving the refusal alone leaves the
  // admitting half inert. The legal spelling still parses, and ordinary prose
  // about capabilities (five contract sources write some) still does not trip
  // the shape: it needs the token, a colon AND a declaration keyword.
  assert.deepEqual(
    readContractDeclaration("sign-in.ts", CONTRACT("// capability: requires authEnabled")),
    { key: "requires", value: "authEnabled", source: "sign-in.ts" },
    "the legal spelling still parses",
  );
  assert.deepEqual(
    readContractDeclaration(
      "invite-member.ts",
      CONTRACT("// capability: requires authEnabled and authSignup = invite"),
    ),
    { key: "requires", value: "authEnabled and authSignup = invite", source: "invite-member.ts" },
    "a conjunction still parses",
  );
  for (const prose of [
    " * fulfillment of the injected `clipboard.write` capability.",
    " * Notes: *DRAFT NOTE (capability seam #14a, HUMAN-lite):* any default",
    " * `isStepValid`/`isStepSkippable` capability callbacks (§4.3 — clean",
    "client capability: the `crud-patterns` shapes use it",
  ]) {
    assert.equal(
      readContractDeclaration("steps.ts", CONTRACT(prose), VOCABULARY),
      null,
      `prose about capabilities is not a declaration: ${prose}`,
    );
  }

  // 6e · THE SPELLING RULE IS A FIFTH TOKEN ENUMERATION, AND THE DERIVED RULE IS
  //      WHAT REPLACES IT. Fix round 2: two re-reviewers walked around 6d's rule
  //      on its own terms and the driver reproduced both through the real
  //      generator — `// CAPABILITY: requires authEnabled` and
  //      `// capability: require authEnabled` each exited 0 and silently ungated
  //      `SignIn` at catalog=5. Neither is adversarial; both are typos.
  //
  //      `readsAsDeclaration` now also fires on what the line SAYS: a deployment
  //      configuration field, in a requirement the generator's own parser
  //      accepts, behind one or two words. `capability`, `requires` and `unless`
  //      appear nowhere in that rule, so no spelling of any of them can walk
  //      around it. THE VOCABULARY ARGUMENT IS LOAD-BEARING — without it the rule
  //      has no field set and every case below silently reverts to 6d's.
  for (const [label, line] of [
    ["a shouty marker word", "// CAPABILITY: requires authEnabled"],
    ["a singular keyword", "// capability: require authEnabled"],
    ["title case throughout", "// Capability: Requires authEnabled"],
    ["a fullwidth colon", "// capability： requires authEnabled"],
    ["no colon at all", "// capability requires authEnabled"],
    ["a keyword nobody listed", "// capability: needs authEnabled"],
    ["no marker word at all", "// requires authEnabled"],
    [
      "a conjunction under a wrong keyword",
      "// capability: require authEnabled and authSignup = invite",
    ],
  ]) {
    refusesWith(
      CAPABILITY_REFUSAL.CONTRACT_DECLARATION_MALFORMED,
      () => readContractDeclaration("sign-in.ts", CONTRACT(line), VOCABULARY),
      `a contract declaration with ${label}`,
    );
  }
  // THE MEASURED FALSE-POSITIVE SURFACE, asserted rather than asserted-about.
  // This is the one line in either population — `packages/authoring-surface/guidance/*.md` and the
  // contract source directories — that names a deployment field outside a legal
  // declaration (measured 2026-08-02). If a later widening of the rule starts
  // firing on them, generation breaks on the repo's own GENERATED text, which is
  // the failure mode that sinks a vocabulary-anchored rule.
  for (const [label, line] of [
    [
      "invite-member.ts:15, prose naming a field",
      '// `signup === "invite"`. Under `authEnabled` with `signup=open` there is no',
    ],
    ["a TypeScript object key", "  authEnabled: false,"],
    ["a fenced config example", "  storageEnabled = true"],
    ["a bare field name on its own line", "authEnabled"],
  ]) {
    assert.equal(
      readContractDeclaration("steps.ts", CONTRACT(line), VOCABULARY),
      null,
      `the derived rule fires on real prose: ${label}`,
    );
  }
  // …and the same five lines are safe on the SERVED side, where a false positive
  // would refuse the corpus the generator itself writes.
  for (const line of [
    '// `signup === "invite"`. Under `authEnabled` with `signup=open` there is no',
    "  authEnabled: false,",
  ]) {
    assert.ok(
      parseTopicCapabilities("t", `# t\n\n## S\n\n${line}\n`, VOCABULARY).text.includes(line),
      `the derived rule refused served prose: ${line}`,
    );
  }
  // The derived half of (b): the same unlisted spellings refuse on their way into
  // the SERVED text, not only in a contract source.
  for (const [label, line] of [
    ["a shouty marker word", "// CAPABILITY: requires storageEnabled"],
    ["no marker word at all", "needs storageEnabled"],
    ["a wholly unlisted spelling", "gate: unless authEnabled"],
  ]) {
    refusesWith(
      CAPABILITY_REFUSAL.DECLARATION_SERVED,
      () => parseTopicCapabilities("t", `# t\n\n## S\n\n${line}\n`, VOCABULARY),
      `a served declaration attempt with ${label}`,
    );
  }
  // A KNOWN ESCAPE, pinned so the docstring's honesty is checked rather than
  // trusted: misspell the KEYWORD and the FIELD together and neither rule fires.
  //
  // FIX ROUND 3 CORRECTED WHAT THIS MEANS. Rounds 1 and 2 wrote this up as THE
  // bound — "the only way past is two independent mistakes in one line" — and a
  // re-review falsified that with four forms that misspell NEITHER (see 6g). The
  // assertion is still true; the claim around it was not. It is kept as one named
  // escape among several, not as the edge of the rule.
  assert.equal(
    readContractDeclaration(
      "sign-in.ts",
      CONTRACT("// CAPABILITY: requires authEnabld"),
      VOCABULARY,
    ),
    null,
    "a named escape changed behaviour — update `declarationAttempt`'s accepted-escape list",
  );
  // …while misspelling ONLY the field still refuses, through the legal spelling's
  // own vocabulary check. The pair is what makes the composition total.
  refusesWith(
    CAPABILITY_REFUSAL.UNKNOWN_FIELD,
    () =>
      contractTree(
        "SignIn",
        readContractDeclaration(
          "sign-in.ts",
          CONTRACT("// capability: requires authEnabld"),
          VOCABULARY,
        ),
      ),
    "a legal declaration naming a field that does not exist",
  );

  // 6g · TWO READERS OF ONE GRAMMAR NOW AGREE. Fix round 3, and it is a
  //      CONSISTENCY fix, not a spelling hunt — which is the distinction the
  //      ruling in `declarationAttempt`'s docstring turns on.
  //
  //      The defect: `declarationAttempt` required the tail to fully VALIDATE and
  //      swallowed both parse and validation failures into `null`, while the
  //      exact-opener path refused the identical tail. So
  //      `// capability: requires authEnabled = true` refused
  //      (`capability/field-type-mismatch`, at the tree builder) and
  //      `// requires authEnabled = true` — same tail, different opener — exited
  //      0 with the contract taught ungated. Two paths, one input, two answers,
  //      chosen by nobody.
  //
  //      A tail that PARSES over a real deployment field and then fails
  //      validation is now an attempt. The field test is what keeps this from
  //      becoming a seventh spelling pattern: it is the anchor the derived rule
  //      already stands on.
  {
    // The exact path's answer, pinned first so "they agree" is measured rather
    // than asserted — it refuses downstream of the reader, at the tree builder.
    refusesWith(
      CAPABILITY_REFUSAL.FIELD_TYPE,
      () =>
        contractTree(
          "SignIn",
          readContractDeclaration(
            "sign-in.ts",
            CONTRACT("// capability: requires authEnabled = true"),
            VOCABULARY,
          ),
        ),
      "the exact opener with a tail that parses and fails validation",
    );
    // …and the derived path's answer for the same tail, which used to be `null`.
    for (const [label, line] of [
      ["a boolean field used as a value test", "// requires authEnabled = true"],
      ["a value field used as a bare flag", "// requires authSignup"],
      ["`unless` with the same mismatch", "// unless storageEnabled = false"],
      ["a value outside the field's domain", "// requires authSignup = bogus"],
      ["a conjunction with one bad conjunct", "// requires authEnabled and authSignup"],
    ]) {
      refusesWith(
        CAPABILITY_REFUSAL.CONTRACT_DECLARATION_MALFORMED,
        () => readContractDeclaration("sign-in.ts", CONTRACT(line), VOCABULARY),
        `a declaration attempt whose tail fails validation: ${label}`,
      );
    }
    // A tail that fails validation because it names NO real field is still not an
    // attempt — otherwise this would be an intent classifier again, and every
    // sentence containing a deployment field somewhere would refuse. This is the
    // discriminating half of the rule above.
    for (const [label, line] of [
      ["a fenced config example", "  storageEnabled = true"],
      ["a TypeScript object key", "  authEnabled: false,"],
    ]) {
      assert.equal(
        readContractDeclaration("steps.ts", CONTRACT(line), VOCABULARY),
        null,
        `a tail naming no real field became an attempt: ${label}`,
      );
    }
    // THE ACCEPTED ESCAPES, pinned as INTENDED BEHAVIOUR rather than as a bound
    // waiting to be closed. Each misspells neither the keyword nor the field, and
    // each exits the generator 0 with the contract ungated.
    //
    // THIS IS NOT A DEFECT AGAINST THIS RULE, and a seventh pattern is the wrong
    // response — see `declarationAttempt`'s contract paragraph. Recognising these
    // means classifying an author's INTENT in free-form English, which has no
    // output symptom to key on (a contract's declaration never reaches served
    // text) and is open-ended by construction: rounds 4, 5 and 6 each drew a line
    // and the next natural spelling sat on the other side of it.
    //
    // The completeness guarantee is the `[capgate census]` block in
    // `packages/authoring-surface/test/capability-gated-serving.test.ts`. Measured: each of
    // these four turns three of its assertions red, and its first test names the
    // file and the line to fix. If one of these ever starts refusing here, that
    // is a real change of contract — update the docstring and this list together.
    for (const [label, line] of [
      ["a trailing English word", "// requires authEnabled here"],
      ["an English subject", "// this contract requires authEnabled"],
      ["a marker word and a trailing plea", "// capability requires authEnabled please"],
      ["a bare `=` value with an English tail", "// requires authEnabled = true, probably"],
    ]) {
      assert.equal(
        readContractDeclaration("sign-in.ts", CONTRACT(line), VOCABULARY),
        null,
        `an accepted escape changed behaviour (${label}) — if this is deliberate, update ` +
          "`declarationAttempt`'s accepted-escape list; if it is not, a pattern was widened",
      );
    }
  }

  // (b) — the served-text half. Every legal declaration is stripped before the
  // served lines are collected, so anything `capability:`-shaped that arrives
  // there was read by nothing.
  for (const [label, source] of [
    ["under a heading", "# t\n\n## S\n\n// capability: requires storageEnabled\n"],
    ["inside a fence", "# t\n\n## S\n\n```ts\n// capability: requires storageEnabled\n```\n"],
    ["above the first heading", "# t\n\n// capability: requires storageEnabled\n\n## S\n"],
    [
      "inside a passage",
      "# t\n\n## S\n\n<!-- capability:begin unless authEnabled -->\n" +
        "// capability: requires storageEnabled\n<!-- capability:end -->\n",
    ],
  ]) {
    refusesWith(
      CAPABILITY_REFUSAL.DECLARATION_SERVED,
      () => parseTopicCapabilities("t", source, VOCABULARY),
      `a contract-spelled declaration ${label} in a topic`,
    );
  }
  // Discriminating: the legal marker forms still parse and are still stripped,
  // so the new rule cannot be satisfied by refusing everything.
  {
    const parsed = parseTopicCapabilities(
      "t",
      "# t\n\n## S\n\n<!-- capability: requires storageEnabled -->\n\nbody\n",
      VOCABULARY,
    );
    assert.equal(parsed.sections.length, 1, "the section marker still declares");
    assert.ok(!parsed.text.includes("capability:"), "…and is still stripped from the served text");
  }
}

// 6f · THE PROJECTION CONTRACT TRACKS THE DECLARATION TEXT — the assertions on
//      this leg that a HARDCODED generator cannot satisfy.
//
//      Fix round 2, second finding. The census in
//      `packages/authoring-surface/test/capability-gated-serving.test.ts` kills every crude
//      wrong stub (empty contract, all-`storageEnabled` flags, a bare
//      `InviteMember`, the hardcoded-name-`Set` that motivated it) — but not the
//      SMART one: a generator that hardcodes the six CORRECT trees and never
//      reads a declaration passes the whole block. It has to, because the
//      census's expected trees and its provenance census both originate in the
//      repo's own frozen snapshot, and expected == actual == snapshot consults
//      nothing about the arrow between them.
//
//      NO STATIC ASSERTION CAN CLOSE THAT, and saying so is the finding rather
//      than a dodge: "emitted the right literal" and "read the declaration" are
//      indistinguishable while the declaration and the literal agree. The only
//      discriminator is to VARY THE DECLARATION and require the tree to move. So
//      the coupling is pinned here, in-process, over the generator's own chain —
//      ALL THREE LINKS, from a file on disk:
//
//        contract source file
//          → `readContract`             (reads the declaration off the source)
//          → `readContractDeclaration`  (validates and extracts it)
//          → `buildServingContract`     (compiles it to a predicate tree)
//
//      The middle link matters and is easy to miss: it is a pass-through of one
//      variable, so a table consulted THERE is invisible to a probe that calls
//      the reader and the builder directly. Driving a real file through
//      `readContract` closes it. A hardcoded table at any of the three fails
//      these rows, and the three mutation gates below — one per link — prove that
//      claim rather than asserting it.
{
  const contractDir = mkdtempSync(join(tmpdir(), "gen-guidance-contract-"));
  /** A contract source that is minimal but REAL — `readContract` insists on a
   *  name and a props schema, and refusing a fake is the correct behaviour.
   *
   *  THE FILE NAME IS `sign-in.ts`, NOT `SignIn.ts`, and that is deliberate: the
   *  hardcoded table a regression would keep is keyed on the six REAL source
   *  basenames, so a fixture with a synthetic basename would sail past it and
   *  these rows would prove nothing about the thing they exist to catch. */
  const writeContract = (leaf, name, line) => {
    const file = join(contractDir, leaf);
    writeFileSync(
      file,
      `${line}\nimport * as z from "zod/mini";\n\n` +
        `export const ${name}Contract = {\n  name: "${name}",\n` +
        "  props: z.object({ className: z.optional(z.string()) }),\n" +
        "  requiredProps: [],\n  events: {},\n};\n",
    );
    return file;
  };
  /** One declaration line, all the way from a file to its predicate tree. */
  const treeFor = (leaf, name, line) =>
    contractTree(name, readContract(writeContract(leaf, name, line), VOCABULARY).capability);

  // Each row is a DIFFERENT declaration for the SAME name. A table keyed on the
  // name emits one answer for all of them; only a reader emits four.
  assert.deepEqual(
    treeFor("sign-in.ts", "SignIn", "// capability: requires authEnabled"),
    { kind: "flag", field: "authEnabled" },
    "the declared flag does not reach the projection contract",
  );
  assert.deepEqual(
    treeFor("sign-in.ts", "SignIn", "// capability: requires storageEnabled"),
    { kind: "flag", field: "storageEnabled" },
    "the tree did not follow the declaration's FIELD — this is the hardcode signature",
  );
  assert.deepEqual(
    treeFor("sign-in.ts", "SignIn", "// capability: unless authEnabled"),
    { kind: "not", operand: { kind: "flag", field: "authEnabled" } },
    "the tree did not follow the declaration's POLARITY",
  );
  assert.deepEqual(
    treeFor(
      "invite-member.ts",
      "InviteMember",
      "// capability: requires authEnabled and authSignup = invite",
    ),
    {
      kind: "and",
      operands: [
        { kind: "flag", field: "authEnabled" },
        { kind: "equals", field: "authSignup", value: "invite" },
      ],
    },
    "the tree did not follow the declaration's STRUCTURE",
  );
  // …and the NAME side is read too: a table keyed on a frozen six-name roster
  // cannot answer for a seventh.
  assert.deepEqual(
    treeFor("some-seventh.ts", "SomeSeventhContract", "// capability: requires storageEnabled"),
    { kind: "flag", field: "storageEnabled" },
    "a name outside the frozen six gets no tree — the roster is hardcoded",
  );
  // Non-vacuity: a chokepoint returning the same tree for everything satisfies
  // any single row above. Four declarations, four distinct trees.
  const distinct = new Set(
    [
      "// capability: requires authEnabled",
      "// capability: requires storageEnabled",
      "// capability: unless authEnabled",
      "// capability: requires authEnabled and authSignup = invite",
    ].map((line) => JSON.stringify(treeFor("sign-in.ts", "SignIn", line))),
  );
  assert.equal(distinct.size, 4, "four different declarations produced fewer than four trees");
  rmSync(contractDir, { recursive: true, force: true });
}

// 7 · Section markers attach to the section MCP serves, and are stripped too.
{
  const source =
    "# t\n\n## Blobs\n\n<!-- capability: requires storageEnabled -->\n\nbody\n\n## Other\n\nmore\n";
  const parsed = parseTopicCapabilities("t", source, VOCABULARY);
  assert.equal(parsed.sections.length, 1);
  assert.equal(parsed.sections[0].heading, "Blobs");
  assert.equal(parsed.sections[0].line, 5);
  assert.deepEqual(parsed.sections[0].requirement, { kind: "flag", field: "storageEnabled" });
  assert.equal(parsed.text, "# t\n\n## Blobs\n\n\nbody\n\n## Other\n\nmore\n");
  assert.ok(!parsed.text.includes("capability:"), "the marker is not served to the agent");
}
{
  // `unless` on a section, and the predicate case the plan names: a section
  // servable only under `AUTH_ENABLED ∧ signup = invite`.
  const parsed = parseTopicCapabilities(
    "t",
    "# t\n\n## Invites\n\n<!-- capability: requires authEnabled and authSignup = invite -->\n",
    VOCABULARY,
  );
  assert.equal(parsed.sections[0].requirement.kind, "and");
}
refusesWith(
  CAPABILITY_REFUSAL.MARKER_OUTSIDE_SECTION,
  () =>
    parseTopicCapabilities(
      "t",
      "# t\n\n<!-- capability: requires storageEnabled -->\n",
      VOCABULARY,
    ),
  "a marker before the first heading",
);
refusesWith(
  CAPABILITY_REFUSAL.MARKER_DUPLICATE,
  () =>
    parseTopicCapabilities(
      "t",
      "# t\n\n## S\n\n<!-- capability: requires storageEnabled -->\n<!-- capability: unless authEnabled -->\n",
      VOCABULARY,
    ),
  "two declarations on one section",
);
refusesWith(
  CAPABILITY_REFUSAL.MARKER_IN_FENCE,
  () =>
    parseTopicCapabilities(
      "t",
      "# t\n\n## S\n\n```tsx\n<!-- capability: requires storageEnabled -->\n```\n",
      VOCABULARY,
    ),
  "a marker inside a fenced example",
);
// Fix round 1, item 4 — a fence-internal `## ` is example text, not a heading.
// `splitSections` counted one, so a declaration after an example heading
// attached to a PHANTOM section and gated the wrong unit, silently. Section
// markers go into topics that are mostly code examples.
{
  const parsed = parseTopicCapabilities(
    "t",
    "# t\n\n## Real\n\n```tsx\n## Fake\n```\n<!-- capability: requires storageEnabled -->\n",
    VOCABULARY,
  );
  assert.deepEqual(
    parsed.sections.map((s) => s.heading),
    ["Real"],
    "the declaration attaches to the served section, not the example heading",
  );
}

// Fix round 1, item 2 — a marker inside a generator-owned profile region.
// It used to vanish: the applier replaces the region body, so by the time the
// capability parser reads the topic the declaration is gone — no declaration, no
// refusal, and the section serves ungated. Every OTHER misplacement already
// refused with a code; this was the hole in that enumeration.
{
  const blocks = new Map([["signal", "generated body"]]);
  const inRegion =
    "# t\n\n## S\n\n<!-- profile:begin signal -->\n" +
    "<!-- capability: requires storageEnabled -->\nstale\n<!-- profile:end signal -->\n";
  refusesWith(
    CAPABILITY_REFUSAL.MARKER_IN_PROFILE_REGION,
    () => applyProfileBlocks({ "t.md": inRegion }, blocks),
    "a capability marker inside a profile region",
  );
  // The discriminating half, and it is load-bearing: ordinary vandalism in a
  // region body is still HEALED, not refused. A generator that cannot repair the
  // one region it owns is worse than the bug above.
  const vandalised =
    "# t\n\n## S\n\n<!-- profile:begin signal -->\n<!-- not a marker -->\nstale\n" +
    "<!-- profile:end signal -->\n";
  assert.ok(
    applyProfileBlocks({ "t.md": vandalised }, blocks).files["t.md"].includes("generated body"),
    "a hand-edited region body is still healed",
  );
}

// The same marker one line below the fence is a real declaration — without this
// the case above could be passing because the marker is never read at all.
{
  const parsed = parseTopicCapabilities(
    "t",
    "# t\n\n## S\n\n```tsx\nconst x = 1;\n```\n<!-- capability: requires storageEnabled -->\n",
    VOCABULARY,
  );
  assert.equal(parsed.sections.length, 1, "a marker outside the fence still declares");
}

// Authored comment markers admit valid declarations and refuse malformed ones.
{
  const blocks = new Map([["signal", "generated body"]]);
  const withMarker =
    "# t\n\n## S\n\n<!-- capability: requires storageEnabled -->\n\n" +
    "<!-- profile:begin signal -->\ngenerated body\n<!-- profile:end signal -->\n";
  // ADMIT: the hand-authored applier passes a capability marker through
  // untouched — WHERE it may sit is `parseTopicCapabilities`'s rule, not this
  // one, and a second copy of that rule here is the defect #493 named.
  assert.equal(
    applyProfileBlocks({ "t.md": withMarker }, blocks).files["t.md"],
    withMarker,
    "a capability marker is admitted by the hand-authored comment rule",
  );
  // REFUSE, one line away: the trigger is still total.
  //
  // PINNED BY CODE, not only by wording. Fix round 1 (Q-S1): this refusal used
  // to be a plain `Error` with no `code`, so the only handle a test had on it
  // was its prose — and a refusal that fires for the wrong reason reads exactly
  // like one that fires for the right one. It is the refusal every misspelled
  // capability marker takes, which makes it load-bearing for this leg.
  let nearMiss = null;
  try {
    applyProfileBlocks(
      { "t.md": withMarker.replace("## S", "## S\n\n<!-- capability:requires storageEnabled -->") },
      blocks,
    );
  } catch (e) {
    nearMiss = e;
  }
  assert.ok(nearMiss, "a near-miss capability marker still refuses");
  assert.equal(nearMiss.code, CAPABILITY_REFUSAL.COMMENT_NOT_A_MARKER);
  assert.equal(nearMiss.name, "CapabilityDeclarationError");
  assert.match(
    nearMiss.message,
    /an HTML comment that is not a profile marker or a capability marker/,
  );
}

// 7c · #493(a) — there is ONE fence reader now. `applyOne` used to keep its own
//      (`/^\s*```/`, toggled per line), which disagreed with the corpus's
//      lexical contract on measurable inputs. An INDENTED fence is one of them:
//      the old reader toggled on it and reported nothing, the shared parser
//      calls it a violation. This case is red only because the applier asks the
//      shared parser.
assert.throws(
  () =>
    applyProfileBlocks(
      { "t.md": "# t\n\n  ```tsx\nconst x = 1;\n  ```\n" },
      new Map([["signal", "generated body"]]),
    ),
  /t\.md:3: contains a forbidden fence run/,
  "the applier reads fences through the corpus's one fence authority",
);

// 8 · The committed corpus reads clean through the real parser, and the parser
//     removes EXACTLY the declaration lines from it — nothing more.
//
//     This check used to assert the served text was byte-identical to the source
//     and that every topic declared nothing. Both were true only while nothing
//     declared; the claim is restated as the property that survives: served
//     text = source minus the declaration lines. The oracle is derived from
//     the source by an independent, simpler strip, so a parser that swallowed
//     one adjacent line fails here rather than in a bundle diff nobody reads.
{
  // The roster comes from the generator's own lists, never a copy: a newly added
  // topic has to be read by this check the day it is added, not the day someone
  // remembers to extend a list here.
  const roster = HAND_WRITTEN;
  const sources = Object.fromEntries(
    roster.map((topic) => [
      `${topic}.md`,
      readFileSync(join(REPO, "packages", "authoring-surface", "guidance", `${topic}.md`), "utf8"),
    ]),
  );
  /** The source with its declarations removed, computed the naive way. */
  const strippedOf = (source) => {
    const lines = source.split("\n");
    let start = 0;
    if (lines[0] === "---") {
      const close = lines.indexOf("---", 1);
      assert.notEqual(close, -1, "a frontmatter block that never closes");
      start = close + 1;
      while (lines[start] !== undefined && lines[start].trim() === "") start++;
    }
    return lines
      .slice(start)
      .filter(
        (line) => !/^<!-- capability:(begin .+|end) -->$|^<!-- capability: .+ -->$/.test(line),
      )
      .join("\n");
  };
  const { text, declarations } = parseCorpusCapabilities(sources, VOCABULARY);
  assert.equal(Object.keys(declarations).length, roster.length, "every topic was read");
  assert.equal(roster.length, HAND_WRITTEN.length, "every authored topic was read");
  for (const [name, source] of Object.entries(sources)) {
    assert.equal(
      text[name],
      strippedOf(source),
      `${name}: served text is source minus declarations`,
    );
  }
  // The census, stated with its population, and non-vacuous in both directions:
  // a parser that read nothing would satisfy every per-topic assertion above.
  const declaring = Object.entries(declarations).filter(
    ([, d]) => d.requirement !== null || d.sections.length > 0 || d.passages.length > 0,
  );
  assert.ok(
    declaring.length > 0,
    "the corpus declares nothing — the parser read past every marker",
  );
  assert.deepEqual(
    declarations["storage.md"].requirement,
    { kind: "flag", field: "storageEnabled" },
    "the storage topic's whole-topic requirement",
  );
}

// 9 · The vocabulary loader's two escapes. An absent package must be reported as
//     absent (so declarations refuse for the right reason), and a package that
//     is present but publishes no field record must throw rather than degrade
//     into "no fields", which would refuse every declaration as a typo.
{
  const absent = await loadDeploymentVocabulary(join(REPO, "packages", "no-such", "deployment.ts"));
  assert.equal(absent.available, false);
  assert.match(absent.reason, /is not in this tree/);
}
{
  const dir = mkdtempSync(join(tmpdir(), "gen-guidance-vocab-"));
  try {
    const empty = join(dir, "deployment.ts");
    writeFileSync(empty, "export const FEATURE_FLAG_DEFAULTS = {};\n");
    await assert.rejects(
      () => loadDeploymentVocabulary(empty),
      /exports no non-empty FEATURE_FLAG_DEFAULTS/,
    );
    const real = join(dir, "real.ts");
    writeFileSync(
      real,
      'export const FEATURE_FLAG_DEFAULTS = { authEnabled: false, authSignup: "invite" };\n' +
        'export const FEATURE_FLAG_DOMAINS = { authSignup: ["open", "invite"] };\n',
    );
    const loaded = await loadDeploymentVocabulary(real);
    assert.equal(loaded.available, true);
    assert.deepEqual(Object.keys(loaded.defaults), ["authEnabled", "authSignup"]);
    assert.deepEqual(loaded.domains.authSignup, ["open", "invite"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 9b · The REAL vocabulary, not only the injected one. With
//      `FEATURE_FLAG_DOMAINS` present, the `value-domain-unavailable`
//      fail-closed is satisfiable and the parser must be measured against
//      the authority it will actually load — a suite that only ever sees a
//      fixture cannot notice that the real record stopped matching it.
{
  const real = await loadDeploymentVocabulary();
  assert.equal(real.available, true, "`@karst/app-host/feature-flags` is in this tree");
  assert.deepEqual(
    Object.keys(real.defaults).sort(),
    ["authEnabled", "authSignup", "storageEnabled"],
    "the field vocabulary is the package's, not a copy",
  );
  // The predicate requirements are trees for, validated end to end.
  assert.deepEqual(
    validateRequirement(
      parseRequirement("authEnabled and authSignup = invite", "t", 1),
      real,
      "t",
      1,
    ),
    {
      kind: "and",
      operands: [
        { kind: "flag", field: "authEnabled" },
        { kind: "equals", field: "authSignup", value: "invite" },
      ],
    },
  );
  // The typo half, against the REAL domain. While no domain was published this
  // and the line above collapsed onto one refusal; they must not now.
  refusesWith(
    CAPABILITY_REFUSAL.VALUE_NOT_IN_DOMAIN,
    () => validateRequirement(parseRequirement("authSignup = invtie", "t", 1), real, "t", 1),
    "a mistyped signup mode against the real domain",
  );
  refusesWith(
    CAPABILITY_REFUSAL.UNKNOWN_FIELD,
    () => validateRequirement(parseRequirement("blobsEnabled", "t", 1), real, "t", 1),
    "a field the real vocabulary does not declare",
  );
  // The package publishes a boolean domain too (`[false, true]`), and a boolean
  // field still takes a bare flag — one spelling per condition, so `and`/`or`
  // read the same everywhere.
  refusesWith(
    CAPABILITY_REFUSAL.FIELD_TYPE,
    () => validateRequirement(parseRequirement("storageEnabled = true", "t", 1), real, "t", 1),
    "a value test on a boolean field, against the real vocabulary",
  );
}

// 10 · WIRING — a malformed declaration in a real topic makes `--check` exit 1.
//      The pure cases above prove the parser; only this proves `main()` consumes
//      it. Both mutations are vocabulary-independent on purpose: a case that
//      depended on `@karst/app-host/feature-flags` being in the tree would flip meaning
//      the moment that package merges.
underMutation(original, `---\nneeds: storageEnabled\n---\n${original}`, ({ status, output }) => {
  assert.equal(status, 1, "unreadable frontmatter must make `--check` exit 1");
  assert.match(output, /server-operations:2/);
  assert.match(output, /capability\/frontmatter-unknown-key/);
});

underMutation(
  original,
  original.replace(BEGIN, `<!-- capability: requires storage && auth -->\n${BEGIN}`),
  ({ status, output }) => {
    assert.equal(status, 1, "an unreadable section marker must make `--check` exit 1");
    assert.match(output, /capability\/expression-unparsable/);
  },
);

// The BACKSTOP, end to end. A double-BOM opener is outside the delimiter rule's
// contract by construction, so this is the case that used to ship `requires:`
// into the served bundle with `--check` saying only "guidance.gen.ts is stale".
underMutation(
  original,
  `﻿﻿---\nrequires: storageEnabled\n---\n\n${original}`,
  ({ status, output }) => {
    assert.equal(status, 1, "a leaked declaration must make `--check` exit 1");
    assert.match(output, /capability\/declaration-shaped-line-served/);
    assert.doesNotMatch(
      output,
      /guidance\.gen\.ts is stale/,
      "it must refuse as a declaration defect, not as ordinary staleness",
    );
  },
);

// The initial clean check plus each mutation's byte-for-byte restoration prove
// that the corpus is clean here; rerunning the complete generator would repeat
// the same inputs and output.

// ───────────────────────────────────────────────────────────────────────────
// 11 · MUTATION GATE — the assertions above are proved to be load-bearing, in
//      repo, on every run.
//
// Fix round 1, item 5. The first cut of this work ran its mutations BY HAND and
// then claimed them in a commit message. A reviewer checked and found the
// committed suite gated four corpus mutations, not nine source ones, and that
// two specific refusals could be deleted with the suite still green. Manual
// mutation is evidence for the author; it is not CI evidence, and a claim in a
// commit message outlives the report that qualified it.
//
// Each row disables ONE guard in a COPY of `gen-guidance.mjs` and re-asserts the
// property that guard exists for. The mutant must make that property fail — and
// fail as an assertion, not as an unrelated crash, because a mutant that merely
// explodes proves nothing about whether the suite would have noticed. A row
// whose target text no longer exists is a hard failure too: a mutation that
// silently stops applying is a gate that silently stops gating.
//
// The copy lives in `scripts/` because the module resolves `repoRoot` from its
// own location and reaches `@karst/crypto` at import time; from a temp
// directory it cannot load at all.
// ───────────────────────────────────────────────────────────────────────────

const MUTANT_PREFIX = "gen-guidance.__mutant-";
const GEN_GUIDANCE = join(SCRIPT_DIR, "gen-guidance.mjs");

// A crashed earlier run can strand one. Sweep before, so a stale mutant is never
// mistaken for a source file, and never lingers as an untracked surprise.
for (const entry of readdirSync(SCRIPT_DIR)) {
  if (entry.startsWith(MUTANT_PREFIX)) rmSync(join(SCRIPT_DIR, entry), { force: true });
}

let mutantSeq = 0;

async function mutationGate(label, find, replace, probe) {
  const source = readFileSync(GEN_GUIDANCE, "utf8");
  assert.ok(
    source.includes(find),
    `mutation "${label}" no longer applies — its target text is gone from gen-guidance.mjs, so ` +
      "this gate has stopped gating. Re-aim it at the guard's new spelling.",
  );
  const mutated = source.replace(find, replace);
  assert.notEqual(mutated, source, `mutation "${label}" changed nothing`);

  const file = join(SCRIPT_DIR, `${MUTANT_PREFIX}${process.pid}-${mutantSeq++}__.mjs`);
  writeFileSync(file, mutated);
  try {
    const mutant = await import(pathToFileURL(file).href);
    let caught = null;
    try {
      probe(mutant);
    } catch (e) {
      caught = e;
    }
    assert.ok(
      caught,
      `mutation "${label}" SURVIVED — the property it breaks is not actually asserted anywhere`,
    );
    // WHAT COUNTS AS CAUGHT, and why it is two things rather than one.
    //
    // An assertion failure is the obvious one: the probe looked and the property
    // was gone. A CODED REFUSAL counts too, and that is not a loosening — it is
    // the outcome this whole task is about. Disabling the frontmatter strip, for
    // instance, no longer produces wrong output: the served-declaration backstop
    // refuses it first. A second guard catching the first guard's failure is
    // defence in depth, and scoring it "unrelated" would push the suite toward
    // removing the second guard.
    //
    // Everything else — a `TypeError`, a `ReferenceError`, an uncoded throw —
    // is the mutant breaking in a way that proves nothing about whether the
    // suite would have noticed the real defect. That is the house line too: an
    // uncoded escape is the failure, a coded refusal is not.
    const caughtAsAssertion = caught.code === "ERR_ASSERTION";
    const caughtAsRefusal = caught.name === "CapabilityDeclarationError";
    assert.ok(
      caughtAsAssertion || caughtAsRefusal,
      `mutation "${label}" failed as ${caught.constructor?.name} — neither an assertion nor a ` +
        `coded refusal, so the mutant broke in an unrelated way and proves nothing: ` +
        caught.message,
    );
  } finally {
    rmSync(file, { force: true });
  }
}

/** `refusesWith` bound to a mutant module's export set. */
const refusesIn = (fn, code, what) => refusesWith(code, fn, what);

const MARKED_REGION = new Map([["signal", "generated body"]]);

const MUTATIONS = [
  [
    "frontmatter is not stripped from the served text",
    "return { entries, endLine: close + 1 };",
    "return { entries, endLine: 0 };",
    (m) =>
      assert.equal(
        m.parseTopicCapabilities("t", "---\nrequires: storageEnabled\n---\n# t\n", VOCABULARY).text,
        "# t\n",
      ),
  ],
  [
    "a near-miss frontmatter OPENER is read as prose",
    'if (opener === "attempt") refuseDelimiterAttempt(topic, 1, lines[0], "opener");',
    "",
    (m) =>
      refusesIn(
        () =>
          m.parseTopicCapabilities("t", "--- \nrequires: storageEnabled\n---\n# t\n", VOCABULARY),
        CAPABILITY_REFUSAL.FRONTMATTER_DELIMITER,
        "near-miss opener",
      ),
  ],
  [
    "a near-miss frontmatter CLOSER is read as prose",
    'if (kind === "attempt") refuseDelimiterAttempt(topic, i + 1, lines[i], "closer");',
    "",
    (m) =>
      refusesIn(
        () =>
          m.parseTopicCapabilities("t", "---\nrequires: storageEnabled\n--- \n# t\n", VOCABULARY),
        CAPABILITY_REFUSAL.FRONTMATTER_DELIMITER,
        "near-miss closer",
      ),
  ],
  [
    "the served-declaration backstop is removed",
    "  assertNoServedDeclaration(topic, lines, endLine, inFence);",
    "",
    // RE-AIMED IN FIX ROUND 2, and the reason is worth reading before re-aiming
    // it again. This row used to probe `requires: storageEnabled` behind a
    // double-BOM opener, and that case now REFUSES with the same code even with
    // this guard deleted — `pushServed`'s derived rule (`readsAsDeclaration`)
    // catches a leaked well-formed declaration too. That is defence in depth and
    // it is the right outcome, but it made this row score "SURVIVED": with two
    // guards on one property, deleting either one is invisible.
    //
    // So the probe moves to the case only THIS guard sees — a declaration whose
    // FIELD is not in the vocabulary. The derived rule cannot fire on it (no tail
    // validates) and the `capability:` spelling rule cannot either (no marker
    // word), so `assertNoServedDeclaration` is the sole guard and its removal is
    // observable again. The overlap on the well-formed case is asserted directly
    // in case 6e instead, where it belongs.
    (m) =>
      refusesIn(
        () =>
          m.parseTopicCapabilities(
            "t",
            "﻿﻿---\nrequires: notADeploymentField\n---\n\n# t\n\n## S\n",
            VOCABULARY,
          ),
        CAPABILITY_REFUSAL.DECLARATION_SERVED,
        "double-BOM opener",
      ),
  ],
  [
    "an unknown frontmatter key is ignored",
    "if (!DECLARATION_KEYS.includes(key)) {",
    "if (false) {",
    (m) =>
      refusesIn(
        () => m.parseTopicCapabilities("t", "---\nneeds: storageEnabled\n---\n# t\n", VOCABULARY),
        CAPABILITY_REFUSAL.FRONTMATTER_UNKNOWN_KEY,
        "unknown key",
      ),
  ],
  [
    "a value outside its field's domain is admitted",
    "if (!domain.includes(ast.value)) {",
    "if (false) {",
    (m) =>
      refusesIn(
        () =>
          m.validateRequirement(
            m.parseRequirement("authSignup = invtie", "t", 1),
            VOCABULARY,
            "t",
            1,
          ),
        CAPABILITY_REFUSAL.VALUE_NOT_IN_DOMAIN,
        "value outside domain",
      ),
  ],
  [
    "a declaration with no vocabulary is admitted unchecked",
    "if (!vocabulary.available) {",
    "if (!vocabulary.available) { return ast; }\n  if (false) {",
    (m) =>
      refusesIn(
        () =>
          m.validateRequirement(
            m.parseRequirement("storageEnabled", "t", 1),
            m.NO_DEPLOYMENT_VOCABULARY,
            "t",
            1,
          ),
        CAPABILITY_REFUSAL.VOCABULARY_UNAVAILABLE,
        "no vocabulary",
      ),
  ],
  [
    "a marker inside a fenced example is read as a declaration",
    "        inFence.has(lineNumber),\n        topic,",
    "        false,\n        topic,",
    (m) =>
      refusesIn(
        () =>
          m.parseTopicCapabilities(
            "t",
            "# t\n\n## S\n\n```tsx\n<!-- capability: requires storageEnabled -->\n```\n",
            VOCABULARY,
          ),
        CAPABILITY_REFUSAL.MARKER_IN_FENCE,
        "marker in fence",
      ),
  ],
  [
    "a marker inside a generator-owned profile region vanishes",
    "        true,\n        topic,\n        lineNumber,\n        line,\n        CAPABILITY_REFUSAL.MARKER_IN_PROFILE_REGION,",
    "        false,\n        topic,\n        lineNumber,\n        line,\n        CAPABILITY_REFUSAL.MARKER_IN_PROFILE_REGION,",
    (m) =>
      refusesIn(
        () =>
          m.applyProfileBlocks(
            {
              "t.md":
                "# t\n\n## S\n\n<!-- profile:begin signal -->\n" +
                "<!-- capability: requires storageEnabled -->\nx\n<!-- profile:end signal -->\n",
            },
            MARKED_REGION,
          ),
        CAPABILITY_REFUSAL.MARKER_IN_PROFILE_REGION,
        "marker in profile region",
      ),
  ],
  [
    "a section marker is left in the served text",
    "      // Stripped: a marker left in the served text is markup the agent reads.\n      continue;",
    "      served.push(line);\n      continue;",
    (m) =>
      assert.ok(
        !m
          .parseTopicCapabilities(
            "t",
            "# t\n\n## S\n<!-- capability: requires storageEnabled -->\n",
            VOCABULARY,
          )
          .text.includes("capability:"),
      ),
  ],
  [
    "the applier stops reading fences through the shared authority",
    "  if (violations.length > 0) {",
    "  if (false) {",
    (m) =>
      assert.throws(
        () => m.applyProfileBlocks({ "t.md": "# t\n\n  ```tsx\nx\n  ```\n" }, MARKED_REGION),
        /contains a forbidden fence run/,
      ),
  ],
  [
    "heading discovery stops being fence-aware",
    "  if (inFence.has(lineNumber)) return null;\n  return /^##",
    "  return /^##",
    (m) =>
      assert.deepEqual(
        m
          .parseTopicCapabilities(
            "t",
            "# t\n\n## Real\n\n```tsx\n## Fake\n```\n<!-- capability: requires storageEnabled -->\n",
            VOCABULARY,
          )
          .sections.map((s) => s.heading),
        ["Real"],
      ),
  ],
  // ── The two hardcode mutants (fix round 2, finding 2) ────────────────────
  //
  // These are the SMART stubs the census cannot kill: each emits the six
  // CORRECT trees, so every static assertion in the family stays green. They
  // exist to prove that case 6f is the thing that dies, and that "the census
  // witnesses the declarations" is a claim with a failing witness behind it
  // rather than a claim about a snapshot.
  //
  // One mutant per LINK of the chain, because a hardcode at any of the three is
  // the same regression and no one of them covers the others. Each mutant keeps
  // every refusal intact and replaces only the VALUE — that is what makes it the
  // smart stub rather than a crude one, and what makes it survive the census.
  [
    "the declaration is discarded between the reader and the contract record",
    "  const declaration = readContractDeclaration(file, src, vocabulary);",
    "  const declaration = readContractDeclaration(file, src, vocabulary) && (() => {\n" +
      '    const T = { "sign-in.ts": "authEnabled", "user-menu.ts": "authEnabled",\n' +
      '      "invite-member.ts": "authEnabled and authSignup = invite",\n' +
      '      "attachment.ts": "storageEnabled", "file-input.ts": "storageEnabled",\n' +
      '      "image.ts": "storageEnabled" };\n' +
      "    const b = path.basename(file);\n" +
      '    return { key: "requires", value: T[b] ?? "authEnabled", source: b };\n' +
      "  })();",
    (m) => {
      const dir = mkdtempSync(join(tmpdir(), "gen-guidance-mutant-contract-"));
      const file = join(dir, "sign-in.ts");
      writeFileSync(
        file,
        '// capability: requires storageEnabled\nimport * as z from "zod/mini";\n\n' +
          'export const SignInContract = {\n  name: "SignIn",\n' +
          "  props: z.object({ className: z.optional(z.string()) }),\n" +
          "  requiredProps: [],\n  events: {},\n};\n",
      );
      try {
        assert.deepEqual(m.readContract(file, VOCABULARY).capability, {
          key: "requires",
          value: "storageEnabled",
          source: "sign-in.ts",
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  ],
  [
    "contract declarations are read from a hardcoded table, not from the source",
    "export function readContractDeclaration(file, src, vocabulary = NO_DEPLOYMENT_VOCABULARY) {",
    "export function readContractDeclaration(file, src, vocabulary = NO_DEPLOYMENT_VOCABULARY) {\n" +
      '  const HARDCODED = { "sign-in.ts": "authEnabled", "user-menu.ts": "authEnabled",\n' +
      '    "invite-member.ts": "authEnabled and authSignup = invite",\n' +
      '    "attachment.ts": "storageEnabled", "file-input.ts": "storageEnabled",\n' +
      '    "image.ts": "storageEnabled" };\n' +
      "  const hit = HARDCODED[path.basename(file)];\n" +
      '  if (hit !== undefined) return { key: "requires", value: hit, source: path.basename(file) };',
    (m) =>
      assert.deepEqual(
        m.readContractDeclaration(
          "sign-in.ts",
          '// capability: requires storageEnabled\nimport * as z from "zod/mini";\n',
          VOCABULARY,
        ),
        { key: "requires", value: "storageEnabled", source: "sign-in.ts" },
      ),
  ],
  [
    // Fix round 3, and the row that keeps the two readers agreeing. Delete this
    // branch and a tail that parses over a real field but fails validation goes
    // back to being swallowed into `null` — which is the exact-opener path's
    // answer to the same input, minus the refusal.
    "a declaration attempt that fails VALIDATION is swallowed instead of refused",
    "      if (namesADeploymentField(ast, vocabulary)) return ast;",
    "",
    (m) =>
      refusesIn(
        () =>
          m.readContractDeclaration(
            "sign-in.ts",
            '// requires authEnabled = true\nimport * as z from "zod/mini";\n',
            VOCABULARY,
          ),
        CAPABILITY_REFUSAL.CONTRACT_DECLARATION_MALFORMED,
        "a tail that parses over a real field and fails validation",
      ),
  ],
];

for (const [label, find, replace, probe] of MUTATIONS) {
  await mutationGate(label, find, replace, probe);
}

// ─── The harness's own two directions, proved rather than claimed ───────────
//
// A gate that always reports "caught" is worth nothing, and the first cut of
// this harness was exactly that for its `refusesWith` probes: cross-module
// `instanceof` made a SURVIVING mutation fail the probe's own type assertion,
// so seven rows scored green whatever the mutant did. The claim "a surviving
// mutation reds it" was true only for the probes that happened not to use
// `refusesWith` — which is how it got past a manual check. It is a gate now.

/** `mutationGate` must itself refuse, with this reason. */
async function harnessRefuses(reason, label, find, replace, probe) {
  await assert.rejects(
    () => mutationGate(label, find, replace, probe),
    reason,
    `the mutation harness failed to refuse: ${label}`,
  );
}

// Direction 1 · SURVIVAL, through a `refusesWith` probe. The mutation changes
// bytes and nothing else, so the guard still fires and the probe still passes —
// which is precisely what "the mutation survived" looks like.
await harnessRefuses(
  /SURVIVED/,
  "control: an inert edit, probed through refusesWith",
  'const FRONTMATTER_DELIMITER = "---";',
  'const FRONTMATTER_DELIMITER = "---"; /* inert */',
  (m) =>
    refusesIn(
      () => m.parseTopicCapabilities("t", "---\nneeds: storageEnabled\n---\n# t\n", VOCABULARY),
      CAPABILITY_REFUSAL.FRONTMATTER_UNKNOWN_KEY,
      "control",
    ),
);

// Direction 2 · A MUTATION THAT NO LONGER APPLIES. A gate whose target text has
// moved has stopped gating, silently, which is worse than a red.
await harnessRefuses(
  /no longer applies/,
  "control: a target that is not in the file",
  "THIS TEXT IS NOT IN gen-guidance.mjs",
  "x",
  () => assert.fail("unreachable — the mutation cannot be applied"),
);

// Direction 3 · An unrelated crash is not a catch. The mutant here throws a
// TypeError from inside the parser; the probe re-throws it, and the harness
// says so rather than scoring the row green.
await harnessRefuses(
  /broke in an unrelated way/,
  "control: a mutant that crashes instead of refusing",
  '  const opener = delimiterKind(lines[0] ?? "");',
  "  const opener = delimiterKind(lines[0].nope.nope);",
  (m) =>
    refusesIn(
      () => m.parseTopicCapabilities("t", "---\nneeds: storageEnabled\n---\n# t\n", VOCABULARY),
      CAPABILITY_REFUSAL.FRONTMATTER_UNKNOWN_KEY,
      "control",
    ),
);

assert.ok(
  readdirSync(SCRIPT_DIR).every((entry) => !entry.startsWith(MUTANT_PREFIX)),
  "every mutant copy was cleaned up",
);

// Tool and diagnostic names in a topic: prose words are tools, fenced and spanned code is not;
// every code, fenced or not, is a registry row. Pure: the authorities are given.
{
  const authorities = {
    tools: new Set(["read_history"]),
    codes: new Set(["KST_TEST_A"]),
  };
  const check = (markdown) => checkGuidanceNames({ "t.md": markdown }, authorities);
  check(
    "Call read_history or `read_history`; KST_TEST_A.\n\n```ts\nconst created_at = 1;\n```\n\nA `{ updated_at: 2 }` span.\n",
  );
  assert.throws(() => check("Call\nread_histories.\n"), /t\.md:2: "read_histories" is not a tool/u);
  assert.throws(() => check("Use `read_histories`.\n"), /"read_histories" is not a tool/u);
  assert.throws(
    () => check("```ts\n// KST_TEST_UNKNOWN\n```\n"),
    /t\.md:2: KST_TEST_UNKNOWN is not a registered diagnostic/u,
  );
  assert.throws(
    () => check("It refuses KST_TEST_UNKNOWN.\n"),
    /KST_TEST_UNKNOWN is not a registered diagnostic/u,
  );
}

// An instruction set's guidance: a variant's `guidance/<topic>.md` replaces, removes and inserts
// `## ` sections of the default topic, and the generated module carries each set's guidance.
{
  const root = mkdtempSync(join(tmpdir(), "gen-guidance-variants-"));
  const variant = (id, topics) => {
    const directory = join(root, id);
    mkdirSync(join(directory, "guidance"), { recursive: true });
    writeFileSync(join(directory, "prompt.md"), `<!--\n${id}\n-->\n`);
    for (const [topic, markdown] of Object.entries(topics))
      writeFileSync(join(directory, "guidance", `${topic}.md`), markdown);
    return directory;
  };
  const compile = (directory) =>
    compileVariantGuidance(readVariantGuidance(directory, HAND_WRITTEN, REPO));
  const defaults = await renderFullGuidanceBundle();
  try {
    const changed = await compile(
      variant("changes", {
        revisions: [
          "## Confirmations",
          "",
          "Fixture confirmations.",
          "",
          "## Program profiles",
          "",
          "## Fixture after",
          "<!-- after: History -->",
          "",
          "Fixture inserted after History.",
          "",
          "## Fixture before",
          "<!-- before: History -->",
          "",
          "Fixture inserted before History.",
          "",
        ].join("\n"),
      }),
    );
    const served = changed.files["revisions.md"];
    const headings = served.split("\n").filter((line) => line.startsWith("## "));
    assert.deepEqual(headings, [
      "## Fixture before",
      "## History",
      "## Fixture after",
      "## Confirmations",
      "## Configuration refusals",
      "## Early previews",
    ]);
    assert.match(
      served,
      /## Confirmations\n\nFixture confirmations\.\n\n## Configuration refusals/u,
    );
    assert.match(served, /## Fixture before\n\nFixture inserted before History\.\n\n## History\n/u);
    for (const name of Object.keys(defaults.files).filter((name) => name !== "revisions.md"))
      assert.equal(changed.files[name], defaults.files[name], `${name} is the default's`);
    assert.notEqual(changed.version, defaults.version);

    const refuses = async (topics, pattern) => {
      const directory = variant(`refused-${String(Math.random()).slice(2)}`, topics);
      await assert.rejects(async () => compile(directory), pattern);
    };
    await refuses(
      { revisions: "## Fixture\n<!-- after: Nowhere -->\n\nText.\n" },
      /guidance\/revisions\.md:2: topic revisions has no section "Nowhere" to insert after/u,
    );
    await refuses({ nowhere: "## History\n\nText.\n" }, /nowhere is not a guidance topic/u);
    await refuses(
      { catalog: "## directory\n\nText.\n" },
      /guidance\/catalog\.md:1: the catalog topic is composed from runtime knowledge/u,
    );
    // A gated section's replacement states its gate, or it would be served to every deployment.
    await refuses(
      { programs: "## Request identity\n\nFixture identity, ungated.\n" },
      /guidance\/programs\.md:1: section "Request identity" is served only where <!-- capability: requires authEnabled --> holds/u,
    );
    const gated = await compile(
      variant("gated", {
        programs:
          "## Request identity\n\n<!-- capability: requires authEnabled -->\n\nFixture identity, gated.\n",
      }),
    );
    assert.match(gated.files["programs.md"], /Fixture identity, gated\./u);
    assert.deepEqual(gated.contract.sections.programs, defaults.contract.sections.programs);
    rmSync(join(root, "gated"), { recursive: true });
    await refuses(
      { revisions: "## History\n\nCall\nread_histories first.\n" },
      /guidance\/revisions\.md:4: "read_histories" is not a tool/u,
    );
    await refuses(
      { revisions: "## Fixture\n\nText.\n" },
      /guidance\/revisions\.md:1: topic revisions has no section "Fixture"; a new section names its place/u,
    );

    // The module: each combination of options by key, `default` first; one whose options change
    // no guidance is the default's.
    variant("prompt-only", {});
    // A refused variant refuses the whole render, whichever of the refused ones it reads first.
    await assert.rejects(
      renderFullGuidanceBundle({ variantsDir: root }),
      /refused-\d+\/guidance\/[a-z-]+\.md:\d+: /u,
    );
    for (const entry of readdirSync(root))
      if (entry.startsWith("refused-")) rmSync(join(root, entry), { recursive: true });
    const bundle = (await renderFullGuidanceBundle({ variantsDir: root })).rendered;
    const sets = bundle.slice(bundle.indexOf("export const INSTRUCTION_SET_GUIDANCE"));
    assert.match(sets, /\n {2}"default": DEFAULT_GUIDANCE_SET,\n {2}"changes": \{\n/u);
    assert.match(sets, /\n {2}"changes\+prompt-only": \{\n/u);
    assert.match(sets, /\n {2}"prompt-only": DEFAULT_GUIDANCE_SET,\n\};\n$/u);
    assert.deepEqual(
      [...sets.matchAll(/^ {6}"([a-z-]+)": \{$/gmu)].map((match) => match[1]),
      ["revisions", "revisions"],
      "a combination lists only the topics its options change",
    );

    // Two options that combine change different sections of one topic: both apply, in id order.
    variant("second", {
      revisions: "## Early previews\n\nFixture early previews.\n",
    });
    const combined = (await renderFullGuidanceBundle({ variantsDir: root })).rendered;
    const both = combined.slice(combined.indexOf('\n  "changes+second": {'));
    const bothText = JSON.parse(
      both.slice(
        both.indexOf('text: "') + "text: ".length,
        both.indexOf('",\n', both.indexOf('text: "')) + 1,
      ),
    );
    assert.match(bothText, /Fixture confirmations\./u);
    assert.match(bothText, /Fixture early previews\./u);
    assert.match(bothText, /## Fixture before\n/u);
    // Two that change one section refuse, naming both files and the section.
    variant("third", { revisions: "## Confirmations\n\nThird confirmations.\n" });
    await assert.rejects(
      renderFullGuidanceBundle({ variantsDir: root }),
      /third\/guidance\/revisions\.md:1: guidance section revisions "Confirmations" is changed by both .*third\/guidance\/revisions\.md and .*changes\/guidance\/revisions\.md:1/u,
    );
    // Unless one group holds both: they never combine.
    writeFileSync(join(root, "changes", "prompt.md"), "<!--\nchanges\n-->\n\n<!-- group: g -->\n");
    writeFileSync(join(root, "third", "prompt.md"), "<!--\nthird\n-->\n\n<!-- group: g -->\n");
    writeFileSync(
      join(root, "groups.md"),
      "## g\n\ntitle: G\nnone: None\nnone-description: Neither.\n",
    );
    const grouped = (await renderFullGuidanceBundle({ variantsDir: root })).rendered;
    assert.doesNotMatch(grouped, /"changes\+[a-z+-]*third"/u);
    assert.match(grouped, /\n {2}"second\+third": \{\n/u);
    for (const id of ["second", "third"]) rmSync(join(root, id), { recursive: true });
    rmSync(join(root, "groups.md"));

    // The checkout's module holds every combination of the checkout's options, nothing else.
    const checkout = defaults.rendered.slice(
      defaults.rendered.indexOf("export const INSTRUCTION_SET_GUIDANCE"),
    );
    const { INSTRUCTION_SETS } =
      await import("../packages/authoring-surface/src/prompt-fragments.gen.ts");
    assert.deepEqual(
      [...checkout.matchAll(/^ {2}"([a-z+-]+)": /gmu)].map((match) => match[1]),
      Object.keys(INSTRUCTION_SETS),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Photo tools: a run's first text is for a conversation with them, its second for every other; a
// stray or misspelled marker refuses instead of serving both texts.
{
  const run =
    "a\n<!-- photo-tools:begin -->\nwith\n<!-- photo-tools:else -->\nwithout\n<!-- photo-tools:end -->\nb\n";
  assert.deepEqual(photoToolsCorpus({ "t.md": run }, true), { "t.md": "a\nwith\nb\n" });
  assert.deepEqual(photoToolsCorpus({ "t.md": run }, false), { "t.md": "a\nwithout\nb\n" });
  for (const broken of [
    run.replace("<!-- photo-tools:else -->\n", ""),
    run.replace("<!-- photo-tools:end -->\n", ""),
    run.replace("<!-- photo-tools:begin -->\n", ""),
    run.replace("with\n", "<!-- photo-tools:begin -->\nwith\n"),
    run.replace("without\n", "without\n<!-- photo-tools:else -->\n"),
  ])
    // Generation resolves both, so one refusal is enough.
    assert.throws(
      () => [true, false].map((held) => photoToolsCorpus({ "t.md": broken }, held)),
      /t\.md: .*photo-tools/u,
    );

  // A photo tool's name outside a run, or in its second text, refuses: every conversation without the
  // tools would read it.
  const unmarked = /design\.md: line \d+ .*photo-tools:begin.*photo-tools:else.*photo-tools:end/u;
  const designFile = join(REPO, "packages", "authoring-surface", "guidance", "design.md");
  const staging = mkdtempSync(join(tmpdir(), "gen-guidance-photo-"));
  try {
    for (const tool of ["photo_search", "photo_use"]) {
      const staged = join(staging, `${tool}.md`);
      writeFileSync(staged, `${readFileSync(designFile, "utf8")}\nCall \`${tool}\`.\n`);
      await assert.rejects(
        renderFullGuidanceBundle({ overlays: new Map([[designFile, staged]]) }),
        unmarked,
      );
      for (const body of [
        `Call \`${tool}\`.`,
        `<!-- photo-tools:begin -->\nWith.\n<!-- photo-tools:else -->\nCall ${tool}.\n<!-- photo-tools:end -->`,
      ])
        await assert.rejects(
          compileVariantGuidance([
            {
              topic: "design",
              file: "variants/fixture/guidance/design.md",
              markdown: `## Images\n\n${body}\n`,
            },
          ]),
          (error) => unmarked.test(error.message) && error.message.includes("variants/fixture/"),
        );
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  // The default corpus has one, and a variant without its own Images section keeps it; a variant
  // whose Images section has no run serves that text to every conversation.
  const bundle = await renderFullGuidanceBundle();
  assert.deepEqual(
    Object.keys(bundle.files).filter((name) => bundle.files[name].includes("photo_search")),
    [],
  );
  assert.match(bundle.rendered, /\n {2}photoTools: \{\n/u);
  const compile = (topic, markdown) =>
    compileVariantGuidance([{ topic, file: `guidance/${topic}.md`, markdown }]);
  const kept = await compile("revisions", "## Confirmations\n\nFixture.\n");
  assert.match(kept.photoTools.files["design.md"], /`photo_search`/u);
  assert.match(kept.photoTools.files["revisions.md"], /\nFixture\.\n/u);
  assert.notEqual(kept.photoTools.version, kept.version);
  const own = await compile("design", "## Images\n\nFixture images.\n");
  assert.equal(own.photoTools, undefined);
  const both = await compile(
    "design",
    "## Images\n\n<!-- photo-tools:begin -->\nCall photo_use.\n<!-- photo-tools:else -->\nNone.\n<!-- photo-tools:end -->\n",
  );
  assert.match(both.files["design.md"], /\nNone\.\n/u);
  assert.match(both.photoTools.files["design.md"], /\nCall photo_use\.\n/u);
}

// The catalog-themes block is one bullet per catalog theme, in catalog order, each its look.
{
  const { CATALOG_THEMES } = await import(
    pathToFileURL(join(REPO, "packages", "catalog", "src", "themes.gen.ts")).href
  );
  const lines = GENERATED_BLOCKS.get("catalog-themes").split("\n");
  assert.deepEqual(
    lines,
    CATALOG_THEMES.map((theme) => `- ${theme.look}`),
  );
  assert.ok(lines.every((line, index) => line.startsWith(`- \`${CATALOG_THEMES[index].id}\`: `)));
}

process.stdout.write(
  "gen-guidance tests: profile block drift and marker coverage are wired into `--check`; " +
    "servability declarations parse, strip, and refuse with a code; " +
    `${MUTATIONS.length} source mutations + ${corpusMutations} corpus mutations are gated\n`,
);
