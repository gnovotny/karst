/**
 * One `cn` for this tree (`[HUMAN]` 2026-08-16: "use the standard `twMerge(clsx(inputs))`").
 *
 * This module previously carried a second, strings-only implementation while the
 * copied solid-ui tree used the standard clsx-flavoured one in `./lib/utils` — two functions with
 * one name and different merge semantics, which is exactly the "silently succeed wrong" class the
 * trust rules forbid. `./lib/utils` is now the single implementation; the registry files import it
 * directly. This re-export is the `./index.ts` barrel's import path and the one
 * `cn` the package publishes.
 */
export { cn } from "./lib/utils";
