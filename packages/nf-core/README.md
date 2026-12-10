# @karst/nf-core

Shared NF representation, validation, codecs, content identities and structural utilities.
Source normalization and printing belong to `@karst/nf-transform`; evaluation belongs to `@karst/nf-interpreter/evaluator`.

The root exports the shared representation and codecs. Narrow entry points are
`/retained-module`, `/browser-publication-v4`, `/kind-schema` and `/nodes`. The kind schema drives
`src/generated/{kinds,nodes,shape}.gen.ts` and the neutral authored-kind vocabulary in `@karst/atlas`.
Regenerate with `pnpm exec tsx scripts/gen-nf-schema.mts`; use `--check` to verify freshness.

The normative contracts are [IR](../../docs/specs/nf-ir.md) §§2–4 and
[rederive](../../docs/specs/nf-ir.md) §§2–6. Package moves do not change kind order, wire bytes,
content-hash domains, ABI or diagnostic identities.
