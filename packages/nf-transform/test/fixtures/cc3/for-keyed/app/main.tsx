import { createMemo } from "solid-js";
// <For> over non-entity string items: an explicit key selector is REQUIRED.
// `keyed` is a single-param arrow returning a primitive (syntax-only check).
// The template's bare-param read (`{label}`) is the zero-length $prop path
// — the whole-item read inside a lifted template.
const labels = createMemo(() => ["alpha", "beta", "gamma"]);

const root = (
  <For each={labels()} keyed={(label) => label}>
    {(label) => <Text>{label}</Text>}
  </For>
);
