# Solid catalog

Projects import the public components and utilities through `karst/catalog`.

## Add a catalog component

1. Write and export the Solid component in `src/solid/`.
2. Beside its module, write `<module>.catalog.ts` with a default `catalogEntry`
   declaration. Standalone components declare `facts` only:

   ```ts
   // src/solid/composite/status-label.catalog.ts
   import { catalogEntry } from "../../solid-roster/catalog-entry";

   export default catalogEntry({
     facts: {
       StatusLabel: {
         description: "Small label for the current status.",
         guidance: "Use as an inline status label.",
         section: "Data display",
       },
     },
   });
   ```

   A family also declares its id, title, root, members, description, guidance and
   directory `section`, plus one complete TSX `example` importing `karst/catalog`
   and a DOM `probe` (`text` or `selector`). See
   [data-table.catalog.ts](src/solid/composite/data-table.catalog.ts). Member
   `ancestors` describe composition; component `relatedExports` describe useful
   alternatives. Optional `directoryOrder` preserves a deliberate order within a
   section; new entries without it follow the existing ordered entries.
3. Add any runtime dependency to this package's `dependencies`. Installs inside
   the release-age cutoff refuse; do not add an exclusion to bypass that refusal.
4. From the repository root, run:

   ```sh
   pnpm install && pnpm catalog:regen && pnpm catalog:verify
   ```

   Verification runs catalog typecheck, catalog Vitest, generated-output checks
   (including production project admission for guidance examples), and generator
   self-tests. Each step prints its outcome and duration. Add `--browser` to
   `pnpm catalog:verify` to prepare the runtime fixture and prove family rendering
   and DOM probes in Chrome. New source files must be staged or marked with
   `git add -N <path>` before release assembly in that browser proof.

The generators own the private and public barrels, sidecar registry, runtime dependency rows, knowledge, style
contract, template tables, guidance and release census. Edit their source inputs;
avoid editing generated files or pinning catalog-wide counts and digests in tests.

## Solid 2 checklist

- An effect apply function's return value is its cleanup, so use a block body.
- Renderer and cell functions run untracked, so read reactive values inside JSX.
- `ownedWrite` is only for internal bridge signals.
- In guidance examples, render/cell callbacks must return JSX; data callbacks such as `getRowId` return their declared data type.
- Prefer `merge` over object spread for getter-bearing options.
