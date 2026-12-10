import { createSignal } from "solid-js";
// Invalid: forged `__m_` identity on wire input — recompute-and-compare
// provenance rejects (same guard as templateDefinitionName).
// Not authorable as source: the legal expression below is the substrate.
// Hostile payload is frozen beside this file as `forged-c-id.forge.json`
// (and re-exported from expression-lift-nf.test.ts) — a concrete pre-claimed
// `__m_<64-hex>` that does NOT match the substrate body.
export function Card(props: { label: string }) {
  const [draft, setDraft] = createSignal("");
  return <Text>{draft().trim().length > 0}</Text>;
}
