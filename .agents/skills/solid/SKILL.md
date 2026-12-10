---
name: solid
description: Solid 2.0 reference. Use when writing, reviewing or debugging Solid code — components, signals, stores, effects, async, JSX.
---

# Solid 2.0

Read [`CHEATSHEET.md`](CHEATSHEET.md) before writing Solid code. It is upstream's cheatsheet, copied verbatim from
`solid-js@2.0.5` (`packages/solid/CHEATSHEET.md`, MIT, see [`LICENSE`](LICENSE)); keep it unedited.

What the cheatsheet cannot know about Karst:

- `solid-js` resolves to Karst's fork, `@karst/solid-kernel`, pinned at the version above. Import from `solid-js` and
  `@solidjs/web` as the cheatsheet shows; a package that consumes Solid declares
  `"solid-js": "workspace:@karst/solid-kernel@*"` and never `@solidjs/signals`
  ([Solid fork](../../../docs/ENVIRONMENT.md#solid-fork-karstsolid-kernel)).
- A Solid upgrade replaces `CHEATSHEET.md` with the new `solid-js` package's copy and updates the version here
  ([the upgrade runbook](../../../docs/guides/solid-upgrade.md), step 2).
