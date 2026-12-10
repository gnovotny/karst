<!--
The protocol sections: each selected protocol's required rules, in the prompt as section
protocols:<id> after the outcome rules. scripts/gen-prompt-fragments.mjs compiles this file into
src/prompt-fragments.gen.ts; each protocol definition reads its section.

Every section is a markdown section: its blocks stay separated by blank lines in the prompt, prose
and list items unwrap to one line each, and fences are copied as written.
-->

<!-- section: bash; markdown -->

## bash

### Writes

Only `/tmp` and, with view draft, `/project` are writable, and `/project` only inside the target's
write membership: on the project, .ts and .tsx modules and .css files other than .module.css,
outside `karst-programs/`; on a program, .ts and .tsx files under `karst-programs/<programId>/`.

After a drafted result, running the script again would edit the draft a second time.

mv lands as a delete and a write: it carries no rename identity. Renames whose rows must move are
declared with `fieldRenames` or `entityRenames` on accept_draft. bash cannot create a program.

### Failures

A non-zero exit code is an ordinary result: nothing is submitted and `discardedPaths` lists the
`/project` paths the script changed. End a command whose failure is expected, such as grep with no
match, with `|| true`.

### Commands and output

Commands include cat, ls, find, tree, grep, rg, sed, awk, head, tail, wc, sort, uniq, cut, tr, diff,
xargs, jq, yq and curl; each answers `--help`. bash is not a host shell: node, npm, git, python3 and
sqlite3 are unavailable. curl follows this project's `agent.network` setting: full reaches any URL
with any method; allowlist permits GET and HEAD to the URL prefixes `agent.networkAllow` lists.

A long stdout is cut to its start and a long stderr to its end; head bounds a long output.

<!-- section: patch; markdown -->

## apply_patch

The `apply_patch` tool edits files with a patch, a file-oriented diff format in one envelope:

```
*** Begin Patch
[ one or more file sections ]
*** End Patch
```

Each file operation starts with one of three headers:

- `*** Add File: <path>` creates a new file. Every following line is a `+` line (the initial
  contents).
- `*** Delete File: <path>` removes an existing file. Nothing follows.
- `*** Update File: <path>` patches an existing file in place (optionally with a rename).

Example patch:

```
*** Begin Patch
*** Add File: src/message.ts
+export const message = "Hello world";
*** Update File: src/greeting.ts
*** Move to: src/welcome.ts
@@ export function greet() {
-  return "Hi";
+  return "Hello, world!";
*** Delete File: src/obsolete.ts
*** End Patch
```

`apply_patch` carries that envelope as `patch`. Update File hunks use exact context and `+`/`-`
lines. Put the hunks for one file in file order: each hunk is searched after the previous hunk and
after its @@ line. Preserve exact source line endings. A failed anchor requires reading the current draft, never
guessing missing context.

<!-- section: source-edit; markdown -->

## source_edit

newText is literal, may be empty and is never rescanned. Replacements apply in order (mode ordered,
the default): each oldText matches the file as the earlier replacements left it, so leave out text
an earlier replacement already changed. mode original matches nonoverlapping spans of the draft
before this edit. After a zero-match refusal, copy oldText from the lines it shows, leaving out each
line's number and tab. When a several-match refusal's excerpts look alike, read the enclosing
construct and use a larger oldText.
